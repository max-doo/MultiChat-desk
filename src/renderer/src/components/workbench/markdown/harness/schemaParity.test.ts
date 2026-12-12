/**
 * schema 组合冒烟 —— MarkdownEditor 生产装配（nodes/ React spec + 适配层扩展件）
 * 与 harness vanilla 装配的键名/propSchema 一致性验证。
 *
 * 注意：nodes/ 的部分 spec 文件经 import 链触碰 workbenchStore（node 环境无 window），
 * 因此本测试只验证「可导入部分」的形状对齐与键名完整性；
 * 生产装配的完整 schema 创建在 CDP 实机验收覆盖。
 */

import { describe, it, expect } from 'vitest'
import { BlockNoteEditor } from '@blocknote/core'
import {
  createMarkdownBnSchema,
  createMarkdownBnExtensions,
  createVanillaFreezeTableSpecs
} from '../core/irBlockNote'
import { enablePlugins } from './harnessDriver'

describe('schema 装配冒烟', () => {
  it('harness schema 含契约命名表全部键 + 扩展件键', () => {
    const schema = createMarkdownBnSchema()
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [{ type: 'paragraph', content: 'x' }] as never
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)
    const nodeNames = Object.keys(editor.pmSchema.nodes)
    // 契约命名表块
    for (const name of ['footnoteDef', 'htmlTable', 'hr', 'customImage', 'equationBlock']) {
      expect(nodeNames, `block ${name}`).toContain(name)
    }
    // 契约命名表 inline + 扩展件 inline
    for (const name of ['footnoteRef', 'wikiLink', 'citation', 'comment', 'inlineEquation', 'sup', 'sub', 'lineBreak', 'mcLink']) {
      expect(nodeNames, `inline ${name}`).toContain(name)
    }
    expect(nodeNames).not.toContain('inlineCode')
    // 扩展件 style：code（inclusive: false, code: true）与 highlight
    expect(Object.keys(editor.pmSchema.marks)).toContain('code')
    expect(editor.pmSchema.marks.code.spec.inclusive).toBe(false)
    expect(editor.pmSchema.marks.code.spec.code).toBe(true)
    expect(Object.keys(editor.pmSchema.marks)).toContain('highlight')
  })

  it('扩展件与 vanilla 冻结表键名不重叠（组合无覆盖冲突）', () => {
    const ext = createMarkdownBnExtensions()
    const freeze = createVanillaFreezeTableSpecs()
    const inlineOverlap = Object.keys(ext.inlineContent).filter((k) => k in freeze.inlineContent)
    expect(inlineOverlap).toEqual([])
  })

  it('编辑undo链在组合 schema 上工作（enablePlugins 补丁有效性最终确认）', () => {
    const schema = createMarkdownBnSchema()
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [
        {
          type: 'paragraph',
          content: [
            'a',
            { type: 'footnoteRef', props: { footnoteId: 'x' } },
            { type: 'text', text: 'code', styles: { code: true } },
            { type: 'lineBreak', props: { style: 'spaces', marker: '  ' } },
            'b'
          ]
        } as never
      ]
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)
    editor.updateBlock(editor.document[0], { content: 'replaced' } as never)
    expect(editor.undo()).toBe(true)
    const content = editor.document[0].content as Array<{ type: string; styles?: Record<string, unknown> }>
    expect(content.some((c) => c.type === 'footnoteRef')).toBe(true)
    expect(content.some((c) => c.type === 'text' && c.styles?.code === true)).toBe(true)
  })
})
