/**
 * footnoteState 实证——编辑器侧脚注占用采集。
 * 扫描语义主体由 nodes/footnoteNumbering.ts 承担（其自身有 pureLogic 测试），
 * 本测试验证「编辑器实例 → BN document JSON」适配链与关键规则的端到端正确性。
 */
import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, irBlocksToBnJson, type BnJsonBlock } from '../core/irBlockNote'
import { parseMarkdownToIr } from '../core/irParse'
import { enablePlugins } from '../harness/harnessDriver'
import { collectFootnoteState, collectFootnoteStateFromDocument, computeNextFootnoteId, isValidFootnoteId } from './footnoteState'

const schema = createMarkdownBnSchema()

function boot(blocks: BnJsonBlock[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({ schema, initialContent: blocks as never }) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

function bootFromMarkdown(body: string): BlockNoteEditor {
  const parseResult = parseMarkdownToIr(body)
  const conversion = irBlocksToBnJson(parseResult.blocks)
  const initial = conversion.jsonBlocks.length > 0 ? conversion.jsonBlocks : [{ type: 'paragraph', content: [] }]
  return boot(initial)
}

describe('collectFootnoteState（编辑器实例适配）', () => {
  it('footnoteRef 原子与 footnoteDef 块：refIds/defIds/definitions/nextId 全对', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '正文引用', styles: {} },
          { type: 'footnoteRef', props: { footnoteId: '1' } },
          { type: 'text', text: '与', styles: {} },
          { type: 'footnoteRef', props: { footnoteId: 'note' } }
        ]
      } as never,
      {
        type: 'footnoteDef',
        props: { footnoteId: '1' },
        content: [{ type: 'text', text: '第一条定义内容', styles: {} }]
      } as never,
      {
        type: 'footnoteDef',
        props: { footnoteId: 'note' },
        content: [{ type: 'text', text: '命名定义', styles: {} }]
      } as never
    ])
    const snap = collectFootnoteState(editor)
    expect([...snap.refIds].sort()).toEqual(['1', 'note'])
    expect([...snap.defIds].sort()).toEqual(['1', 'note'])
    expect(snap.definitions.get('1')).toBe('第一条定义内容')
    expect(snap.definitions.get('note')).toBe('命名定义')
    expect(snap.nextId).toBe('2')
  })

  it('代码块内的引用与定义行不计入', () => {
    const editor = boot([
      {
        type: 'codeBlock',
        props: {},
        content: [{ type: 'text', text: '示例[^9]与\n[^9]: 伪定义', styles: {} }]
      } as never
    ])
    const snap = collectFootnoteState(editor)
    expect(snap.refIds.size).toBe(0)
    expect(snap.defIds.size).toBe(0)
  })

  it('inlineCode 原子内的 [^1] 文本不扫描；code 样式文本跳过', () => {
    const editor = boot([
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '示例[^7]', styles: { code: true } },
          { type: 'text', text: '普通[^3]', styles: {} }
        ]
      } as never
    ])
    const snap = collectFootnoteState(editor)
    expect(snap.refIds.has('3')).toBe(true)
    expect(snap.refIds.has('7')).toBe(false)
  })

  it('未转换段落定义行回退扫描（First Definition Wins）', () => {
    const editor = boot([
      { type: 'paragraph', content: [{ type: 'text', text: '[^5]: 首条定义', styles: {} }] } as never,
      { type: 'paragraph', content: [{ type: 'text', text: '[^5]: 重复定义应被忽略', styles: {} }] } as never
    ])
    const snap = collectFootnoteState(editor)
    expect(snap.defIds.has('5')).toBe(true)
    expect(snap.definitions.get('5')).toBe('首条定义')
  })

  it('pendingInsert 容器内内容不计入占用（document 级；vanilla harness schema 无 pendingInsert spec）', () => {
    // vanilla harness schema（createMarkdownBnSchema）未含 pendingInsert——编辑器级构造不可行，
    // 该规则属 document JSON 扫描语义，直传 JSON 验证（与 nodes/pureLogic.test.ts 同口径）。
    const snap = collectFootnoteStateFromDocument([
      { type: 'paragraph', content: [{ type: 'text', text: 'x[^1]', styles: {} }] },
      {
        type: 'pendingInsert',
        children: [
          { type: 'footnoteDef', props: { footnoteId: '88' }, content: [{ type: 'text', text: '暂存定义', styles: {} }] }
        ]
      }
    ])
    expect(snap.defIds.has('88')).toBe(false)
    expect(snap.refIds.has('1')).toBe(true)
  })
  it('IR 管道端到端：markdown 原文 [^a] 引用 + 定义行解析后采集正确', () => {
    const editor = bootFromMarkdown('文本[^a]引用\n\n[^a]: 定义正文')
    const snap = collectFootnoteState(editor)
    expect(snap.refIds.has('a')).toBe(true)
    expect(snap.defIds.has('a')).toBe(true)
    expect(snap.definitions.get('a')).toBe('定义正文')
  })

  it('IR 管道端到端：链接型定义行保留 Markdown 链接摘要', () => {
    const editor = bootFromMarkdown(
      '正文[^6]\n\n[^6]: [sohu.com](https://www.sohu.com/a/1081341678_121123887)'
    )
    const snap = collectFootnoteState(editor)
    expect(snap.defIds.has('6')).toBe(true)
    expect(snap.definitions.get('6')).toBe(
      '[sohu.com](https://www.sohu.com/a/1081341678_121123887)'
    )
  })

  it('collectFootnoteStateFromDocument 直传 JSON 形态等价', () => {
    const editor = bootFromMarkdown('引[^x]用')
    const fromEditor = collectFootnoteState(editor)
    const fromDoc = collectFootnoteStateFromDocument(editor.document)
    expect([...fromDoc.refIds]).toEqual([...fromEditor.refIds])
    expect(fromDoc.nextId).toBe(fromEditor.nextId)
  })
})

describe('纯函数 re-export 完整性', () => {
  it('computeNextFootnoteId：跳过占用、数字递增', () => {
    expect(computeNextFootnoteId(new Set(['1', '2', '3']))).toBe('4')
    expect(computeNextFootnoteId(new Set(['note']))).toBe('1')
    expect(computeNextFootnoteId(new Set(['1', '2', '4']))).toBe('5')
  })

  it('isValidFootnoteId', () => {
    expect(isValidFootnoteId('abc')).toBe(true)
    expect(isValidFootnoteId('')).toBe(false)
    expect(isValidFootnoteId('a b')).toBe(false)
    expect(isValidFootnoteId('a]b')).toBe(false)
    expect(isValidFootnoteId('a:b')).toBe(false)
  })
})
