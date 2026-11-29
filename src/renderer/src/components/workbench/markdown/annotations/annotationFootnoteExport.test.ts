/**
 * 标注导出脚注链实证 —— 对照原版 annotationFootnoteExport 语义逐项：
 * 高亮 `==` 包裹 / `[^N]` 仅末片段一次 / 文末脚注定义 / 编号避让 / 文档序编号 /
 * 未定位跳过 / 深拷贝不改入参 / mark-footnote 格式变体。
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { buildAnnotationTextModel, type PmDocLike } from './pmTextModel'
import { exportAnnotationsAsFootnotedMarkdown } from './annotationFootnoteExport'
import { buildAnchorAt } from '../../../../../../shared/utils/annotationAnchors'
import type { Annotation } from '../../../../../../shared/types/annotations'

const schema = createMarkdownBnSchema()

function createEditor(blocks: unknown[]): BlockNoteEditor {
  return BlockNoteEditor.create({
    schema,
    initialContent: blocks as never
  }) as unknown as BlockNoteEditor
}

function docOf(editor: BlockNoteEditor): PmDocLike {
  return (editor._tiptapEditor as unknown as { state: { doc: PmDocLike } }).state.doc
}

function textInline(text: string, styles: Record<string, unknown> = {}) {
  return { type: 'text', text, styles }
}

function makeAnnotation(
  id: string,
  quote: string,
  modelText: string,
  comment: string
): Annotation {
  const start = modelText.indexOf(quote)
  const now = 1700000000000
  return {
    id,
    scope: 'document',
    quote,
    originalQuote: quote,
    anchor:
      start >= 0
        ? buildAnchorAt(modelText, start, start + quote.length)
        : { exact: quote.replace(/\s/g, ''), prefix: '', suffix: '' },
    anchorState: 'anchored',
    anchorRevision: 1,
    comment,
    createdAt: now,
    updatedAt: now
  }
}

function boot(blocks: unknown[]) {
  const editor = createEditor(blocks)
  const model = buildAnnotationTextModel(docOf(editor))
  return { editor, model }
}

function runExport(editor: BlockNoteEditor, annotations: Annotation[], format?: 'highlight-footnote' | 'mark-footnote') {
  return exportAnnotationsAsFootnotedMarkdown({
    pmDoc: docOf(editor),
    blocks: editor.document,
    annotations,
    format
  })
}

describe('annotationFootnoteExport: 基本导出语义', () => {
  it('单标注：范围文本 == 包裹、[^1] 紧随高亮末尾、文末脚注定义', () => {
    const { editor, model } = boot([
      { type: 'paragraph', content: [textInline('正文开头目标文字正文结尾')] }
    ])
    const annotation = makeAnnotation('a1', '目标文字', model.text, '第一条评论')
    const result = runExport(editor, [annotation])
    expect(result.exportedCount).toBe(1)
    expect(result.skippedIds).toEqual([])
    expect(result.markdown).toBe('正文开头==目标文字==[^1]正文结尾\n\n[^1]: 第一条评论')
  })

  it('文档序编号：调用序颠倒时编号仍按正文出现顺序分配', () => {
    const { editor, model } = boot([
      { type: 'paragraph', content: [textInline('先出现的词和后来出现的词收尾')] }
    ])
    const first = makeAnnotation('first', '先出现的词', model.text, '第一')
    const second = makeAnnotation('second', '后来出现的词', model.text, '第二')
    // 颠倒调用序：second 在前
    const result = runExport(editor, [second, first])
    expect(result.exportedCount).toBe(2)
    // xxx=先出现的词 应得 [^1]，yyy=后来出现的词 应得 [^2]
    expect(result.markdown).toContain('==先出现的词==[^1]')
    expect(result.markdown).toContain('==后来出现的词==[^2]')
    expect(result.markdown).toContain('[^1]: 第一')
    expect(result.markdown).toContain('[^2]: 第二')
    // 定义按编号升序排列
    expect(result.markdown.indexOf('[^1]:')).toBeLessThan(result.markdown.indexOf('[^2]:'))
  })

  it('脚注编号避让：文档已有 [^1] 时新分配从 2 起', () => {
    const { editor, model } = boot([
      { type: 'paragraph', content: [textInline('含有目标词的正文')] },
      {
        type: 'footnoteDef',
        props: { footnoteId: '1' },
        content: [textInline('既有脚注')]
      }
    ])
    const annotation = makeAnnotation('a1', '目标词', model.text, '评论')
    const result = runExport(editor, [annotation])
    expect(result.markdown).toContain('==目标词==[^2]')
    expect(result.markdown).toContain('[^2]: 评论')
    expect(result.markdown).not.toContain('==目标词==[^1]')
  })

  it('空评论产出无内容脚注定义 [^N]:（无尾随空格）', () => {
    const { editor, model } = boot([
      { type: 'paragraph', content: [textInline('目标词在这里')] }
    ])
    const annotation = makeAnnotation('a1', '目标词', model.text, '   ')
    const result = runExport(editor, [annotation])
    expect(result.markdown).toContain('\n\n[^1]:')
    expect(result.markdown).not.toContain('[^1]: ')
  })

  it('多行评论归一为 <br> 单行脚注定义', () => {
    const { editor, model } = boot([
      { type: 'paragraph', content: [textInline('目标词在这里')] }
    ])
    const annotation = makeAnnotation('a1', '目标词', model.text, '第一行\n第二行')
    const result = runExport(editor, [annotation])
    expect(result.markdown).toContain('[^1]: 第一行')
    expect(result.markdown).not.toContain('\n第二行')
  })

  it('未定位标注进入 skippedIds 且不产生脚注', () => {
    const { editor, model } = boot([
      { type: 'paragraph', content: [textInline('正文里有目标词')] }
    ])
    const hit = makeAnnotation('hit', '目标词', model.text, '命中')
    const miss = makeAnnotation('miss', '根本不存在的词', model.text, '未命中')
    const result = runExport(editor, [hit, miss])
    expect(result.exportedCount).toBe(1)
    expect(result.skippedIds).toEqual(['miss'])
    expect(result.markdown).not.toContain('[^2]')
  })

  it('无标注时纯序列化，exportedCount 为 0', () => {
    const { editor } = boot([
      { type: 'paragraph', content: [textInline('普通正文')] }
    ])
    const result = runExport(editor, [])
    expect(result.exportedCount).toBe(0)
    expect(result.skippedIds).toEqual([])
    expect(result.markdown).toBe('普通正文')
  })

  it('深拷贝语义：入参 blocks 不被修改', () => {
    const { editor, model } = boot([
      { type: 'paragraph', content: [textInline('目标词在正文里')] }
    ])
    const before = JSON.stringify(editor.document)
    const annotation = makeAnnotation('a1', '目标词', model.text, '评论')
    runExport(editor, [annotation])
    expect(JSON.stringify(editor.document)).toBe(before)
  })

  it('mark-footnote 格式：== 替换为 <mark>', () => {
    const { editor, model } = boot([
      { type: 'paragraph', content: [textInline('目标词在正文里')] }
    ])
    const annotation = makeAnnotation('a1', '目标词', model.text, '评论')
    const result = runExport(editor, [annotation], 'mark-footnote')
    expect(result.markdown).toContain('<mark>目标词</mark>[^1]')
    expect(result.markdown).not.toContain('==目标词==')
  })
})

describe('annotationFootnoteExport: 行内结构语义', () => {
  it('跨行内格式边界：脚注引用只出现一次且在范围末尾', () => {
    const { editor, model } = boot([
      {
        type: 'paragraph',
        content: [
          textInline('ab'),
          textInline('XY', { bold: true }),
          textInline('cd')
        ]
      }
    ])
    const annotation = makeAnnotation('a1', 'bXYc', model.text, '跨界')
    const result = runExport(editor, [annotation])
    expect(result.exportedCount).toBe(1)
    const body = result.markdown.split('\n\n[^1]:')[0]
    const refCount = (body.match(/\[\^1\]/g) ?? []).length
    expect(refCount).toBe(1)
    // 引用位置在高亮范围末尾（c 之后 d 之前）
    expect(body).toMatch(/\[\^1\]d$/)
  })

  it('嵌套列表项内的标注可定位并高亮（DFS key 对应）', () => {
    const { editor, model } = boot([
      {
        type: 'bulletListItem',
        content: [textInline('父项')],
        children: [
          {
            type: 'bulletListItem',
            content: [textInline('子项里的目标词')],
            children: []
          }
        ]
      }
    ])
    const annotation = makeAnnotation('a1', '目标词', model.text, '嵌套评论')
    const result = runExport(editor, [annotation])
    expect(result.exportedCount).toBe(1)
    expect(result.skippedIds).toEqual([])
    expect(result.markdown).toContain('==目标词==[^1]')
    expect(result.markdown).toContain('[^1]: 嵌套评论')
  })

  it('链接文本内部的高亮递归生效，引用挂在链接原子之后', () => {
    const { editor, model } = boot([
      {
        type: 'paragraph',
        content: [
          textInline('前缀'),
          {
            type: 'mcLink',
            props: { href: 'https://example.com', bare: false },
            content: [textInline('链接目标词')]
          },
          textInline('后缀')
        ]
      }
    ])
    const annotation = makeAnnotation('a1', '目标词', model.text, '链接内')
    const result = runExport(editor, [annotation])
    expect(result.exportedCount).toBe(1)
    // 精确形态：高亮在链接内部正确闭合，引用挂在链接原子之后
    expect(result.markdown).toBe(
      '前缀[链接==目标词==](https://example.com)[^1]后缀\n\n[^1]: 链接内'
    )
  })
})
