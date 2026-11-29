/**
 * 锚点三级解析流水线实证 —— 对照生命周期设计第 6 章与设计文档 §4.5：
 * ① 优先级一 tracker 范围（精确/漂移容差/坍缩拒绝）；
 * ② 精确匹配（含重复文本歧义）；③ 有限模糊（shifted/ambiguous/unlocated）；
 * source 投影不走模糊；retentionOf 校验的收紧语义。
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema } from '../core/irBlockNote'
import { buildAnnotationTextModel, type AnnotationTextModel, type PmDocLike } from './pmTextModel'
import {
  resolveAnnotationsOnModel,
  retentionOf,
  DRIFT_RETENTION_THRESHOLD
} from './anchorResolution'
import { buildAnchorAt } from '../../../../../../shared/utils/annotationAnchors'
import type { Annotation } from '../../../../../../shared/types/annotations'
import type { AnnotationTracker } from './annotationDecorations'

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

function textInline(text: string) {
  return { type: 'text', text, styles: {} }
}

function makeAnnotation(
  id: string,
  quote: string,
  modelText: string,
  scope: 'document' | 'source' = 'document'
): Pick<Annotation, 'id' | 'quote' | 'anchor' | 'scope'> {
  const start = modelText.indexOf(quote)
  const anchor =
    start >= 0
      ? buildAnchorAt(modelText, start, start + quote.length)
      : { exact: quote.replace(/\s/g, ''), prefix: '', suffix: '' }
  return { id, quote, anchor, scope }
}

function trackerAt(model: AnnotationTextModel, textStart: number, textEnd: number): AnnotationTracker {
  const from = model.pmPosAtOffsetStart(textStart)!
  const to = model.pmPosAtOffsetEnd(textEnd)!
  return { from, to, empty: false }
}

const BODY = '第一段包含目标文字还有一些后续内容。第二段是别的文字。第三段结尾。'

function boot(body = BODY) {
  const editor = createEditor([{ type: 'paragraph', content: [textInline(body)] }])
  const model = buildAnnotationTextModel(docOf(editor))
  return { editor, model }
}

describe('retentionOf: trigram 保留率', () => {
  it('完全一致为 1，全异为 0，部分保留居中', () => {
    expect(retentionOf('abcdefgh', 'abcdefgh')).toBe(1)
    expect(retentionOf('abcdefgh', 'xyzwvqut')).toBe(0)
    const partial = retentionOf('abcdefgh', 'abcdxxxx')
    expect(partial).toBeGreaterThan(0)
    expect(partial).toBeLessThan(1)
  })

  it('短文本退化为包含判定', () => {
    expect(retentionOf('ab', 'xxabxx')).toBe(1)
    expect(retentionOf('ab', 'xxxx')).toBe(0)
  })
})

describe('anchorResolution: 优先级一 tracker 范围', () => {
  it('tracker 内容与 quote 精确一致 → anchored', () => {
    const { model } = boot()
    const quote = '目标文字'
    const annotation = makeAnnotation('a1', quote, model.text)
    const start = model.text.indexOf(quote)
    const trackers = new Map([['a1', trackerAt(model, start, start + quote.length)]])
    const [result] = resolveAnnotationsOnModel([annotation], model, { trackers })
    expect(result.state).toBe('anchored')
    expect(result.fromPos).toBeDefined()
    expect(result.textStart).toBe(start)
    expect(result.textEnd).toBe(start + quote.length)
  })

  it('tracker 内容轻微漂移（区间扩两个字）→ retention 通过，anchored 原位容差', () => {
    const { model } = boot()
    const quote = '目标文字还有一些'
    const annotation = makeAnnotation('a1', quote, model.text)
    const start = model.text.indexOf(quote)
    // 映射后 tracker 覆盖略大区域，内容以原文为主体（retention 高）
    const trackers = new Map([['a1', trackerAt(model, start, start + quote.length + 2)]])
    const [result] = resolveAnnotationsOnModel([annotation], model, { trackers })
    expect(result.state).toBe('anchored')
  })

  it('tracker 内容严重漂移（retention 不足）→ 拒绝原位容差，落入全文精确匹配', () => {
    const { model } = boot()
    const quote = '目标文字还有一些后续内容'
    const annotation = makeAnnotation('a1', quote, model.text)
    const start = model.text.indexOf(quote)
    // 退化 tracker 覆盖到完全无关的「第二段是别的文字」区域
    const wrongStart = model.text.indexOf('第二段')
    const degraded = trackerAt(model, wrongStart, wrongStart + quote.length)
    const trackers = new Map([['a1', degraded]])
    const [result] = resolveAnnotationsOnModel([annotation], model, { trackers })
    // 优先级一被拒；quote 在文中仍在 → 优先级二精确命中真实位置
    expect(result.state).toBe('anchored')
    expect(result.textStart).toBe(start)
  })

  it('tracker 坍缩（empty）且原文已删 → unlocated', () => {
    const editor = createEditor([{ type: 'paragraph', content: [textInline('完全不同的内容完全不相关')] }])
    const model = buildAnnotationTextModel(docOf(editor))
    const quote = '目标文字还有一些后续内容'
    const annotation = makeAnnotation('a1', quote, BODY)
    const trackers = new Map<string, AnnotationTracker>([['a1', { from: 3, to: 3, empty: true }]])
    const [result] = resolveAnnotationsOnModel([annotation], model, { trackers })
    expect(result.state).toBe('unlocated')
    expect(result.reason).toBe('not-found')
  })
})

describe('anchorResolution: 精确匹配与歧义', () => {
  it('无 tracker 时精确匹配命中 → anchored 并给出 PM 位置', () => {
    const { model } = boot()
    const annotation = makeAnnotation('a1', '目标文字', model.text)
    const [result] = resolveAnnotationsOnModel([annotation], model, { trackers: new Map() })
    expect(result.state).toBe('anchored')
    expect(result.fromPos).toBeDefined()
    expect(result.toPos).toBeGreaterThan(result.fromPos!)
  })

  it('重复文本无消歧信息 → ambiguous（不静默绑定错误位置）', () => {
    const editor = createEditor([
      { type: 'paragraph', content: [textInline('重复内容。重复内容。')] }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    // anchor 不带 occurrence/offsetHint/上下文 → 两个候选同分
    const annotation: Pick<Annotation, 'id' | 'quote' | 'anchor' | 'scope'> = {
      id: 'a1',
      quote: '重复内容',
      anchor: { exact: '重复内容', prefix: '', suffix: '' },
      scope: 'document'
    }
    const [result] = resolveAnnotationsOnModel([annotation], model, { trackers: new Map() })
    expect(result.state).toBe('ambiguous')
  })

  it('occurrence 消歧命中第二个副本', () => {
    const editor = createEditor([
      { type: 'paragraph', content: [textInline('重复内容。重复内容。')] }
    ])
    const model = buildAnnotationTextModel(docOf(editor))
    const second = model.text.indexOf('重复内容', 1)
    const annotation: Pick<Annotation, 'id' | 'quote' | 'anchor' | 'scope'> = {
      id: 'a1',
      quote: '重复内容',
      anchor: buildAnchorAt(model.text, second, second + 4),
      scope: 'document'
    }
    const [result] = resolveAnnotationsOnModel([annotation], model, { trackers: new Map() })
    expect(result.state).toBe('anchored')
    expect(result.textStart).toBe(second)
  })
})

describe('anchorResolution: 模糊匹配与 scope 分区', () => {
  it('精确失败但高保留候选存在 → shifted（document）', () => {
    // 引文足够长触发模糊（16-2000 字符）；锚点带真实前后文（创建时 buildAnchorAt 口径），
    // 原文小改一字后精确失败、模糊命中
    const originalDocText = '前置内容先铺垫几句。这是一段足够长的引文内容专门用来触发模糊匹配算法的各项机制测试。后置内容再补充几句。'
    const quote = '这是一段足够长的引文内容专门用来触发模糊匹配算法的各项机制测试'
    const quoteStart = originalDocText.indexOf(quote)
    const anchor = buildAnchorAt(originalDocText, quoteStart, quoteStart + quote.length)
    const editedDocText = originalDocText.replace('机制测试', '机制改动')
    const editor = createEditor([{ type: 'paragraph', content: [textInline(editedDocText)] }])
    const model = buildAnnotationTextModel(docOf(editor))
    const annotation: Pick<Annotation, 'id' | 'quote' | 'anchor' | 'scope'> = {
      id: 'a1',
      quote,
      anchor,
      scope: 'document'
    }
    const [result] = resolveAnnotationsOnModel([annotation], model, { trackers: new Map() })
    expect(result.state).toBe('shifted')
  })

  it('source 投影不做模糊匹配 → unlocated', () => {
    const originalDocText = '前置内容先铺垫几句。这是一段足够长的引文内容专门用来触发模糊匹配算法的各项机制测试。后置内容再补充几句。'
    const quote = '这是一段足够长的引文内容专门用来触发模糊匹配算法的各项机制测试'
    const quoteStart = originalDocText.indexOf(quote)
    const anchor = buildAnchorAt(originalDocText, quoteStart, quoteStart + quote.length)
    const editedDocText = originalDocText.replace('机制测试', '机制改动')
    const editor = createEditor([{ type: 'paragraph', content: [textInline(editedDocText)] }])
    const model = buildAnnotationTextModel(docOf(editor))
    const annotation: Pick<Annotation, 'id' | 'quote' | 'anchor' | 'scope'> = {
      id: 's1',
      quote,
      anchor,
      scope: 'source'
    }
    const [result] = resolveAnnotationsOnModel([annotation], model, { trackers: new Map() })
    // source 不允许模糊：精确失败即 unlocated（对照 Lexical 版 allowFuzzy 分区）
    expect(result.state).toBe('unlocated')
  })

  it('完全无候选 → unlocated', () => {
    const { model } = boot()
    const annotation: Pick<Annotation, 'id' | 'quote' | 'anchor' | 'scope'> = {
      id: 'a1',
      quote: '原文已被彻底删除的引文内容完全不存在于文档中',
      anchor: { exact: '原文已被彻底删除的引文内容完全不存在于文档中', prefix: '', suffix: '' },
      scope: 'document'
    }
    const [result] = resolveAnnotationsOnModel([annotation], model, { trackers: new Map() })
    expect(result.state).toBe('unlocated')
    expect(result.reason).toBe('not-found')
  })

  it('retention 阈值常量语义：DRIFT_RETENTION_THRESHOLD 为 0.5', () => {
    expect(DRIFT_RETENTION_THRESHOLD).toBe(0.5)
  })
})