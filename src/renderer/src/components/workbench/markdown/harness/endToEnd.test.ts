/**
 * headless 端到端验收 —— 清单 §2.4 步骤 1-5 的逻辑层复跑（架构第七节验收路径 2）。
 *
 * 验收五场景：
 *  S1 无编辑字节恒等（corpus-full / corpus-crlf / corpus-bom-noeol 三语料）
 *  S2 编辑单块 diff 只落该块
 *  S3 undo 恢复透传
 *  S4 块重排/插入/删除未编辑块不动
 *  S5 frontmatter 不动 body
 * 另附 inlineCode 裁定实证（原子 inline vs PM code mark）。
 *
 * 语料复用 scratch/markdown-inventory/corpus/（与内核无关，清单 §2.4 契约）。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { BlockNoteEditor } from '@blocknote/core'
import { createMarkdownBnSchema, type BnJsonBlock } from '../core/irBlockNote'
import { serializeIrBlock } from '../core/irSerialize'
import { convertEol } from '../core/envelope'
import { bnBlockToIr } from '../core/irBlockNote'
import { createHarnessSession, enablePlugins, type HarnessSession } from './harnessDriver'

const schema = createMarkdownBnSchema()

function loadCorpus(name: string): string {
  return readFileSync(resolve(process.cwd(), 'scratch/markdown-inventory/corpus', name), 'utf8')
}

function boot(rawMarkdown: string): HarnessSession {
  return createHarnessSession(rawMarkdown, {
    schema,
    createEditor: (options) => {
      const editor = BlockNoteEditor.create({
        schema: options.schema,
        initialContent: options.initialContent as never
      }) as unknown as BlockNoteEditor
      enablePlugins(editor)
      return editor
    }
  })
}

/** 模拟编辑器一次变更后的同步链驱动（等价生产 onChange → diff → markDirty） */
function sync(session: HarnessSession): void {
  session.handleChange()
}

/** 以原始 IR 锚精确构造「仅替换单块」的期望输出（body 维度） */
function expectedBodyWithBlockReplaced(
  session: HarnessSession,
  irIndex: number,
  serializedReplacementLf: string
): string {
  const body = session.envelope.body
  const ir = session.parseResult.blocks[irIndex]
  const replacement = convertEol(serializedReplacementLf, session.envelope.eol)
  return body.slice(0, ir.byteStart) + replacement + body.slice(ir.byteEnd)
}

describe('e2e S1: 无编辑字节恒等', () => {
  for (const name of ['corpus-full.md', 'corpus-crlf.md', 'corpus-bom-noeol.md']) {
    it(`${name}: load → flush 无编辑 → 逐字节恒等`, () => {
      const raw = loadCorpus(name)
      const session = boot(raw)
      // 结构性断言：所有 IR 块都进入了编辑器（1:1 拉链）
      expect(session.editor.document.length).toBe(session.parseResult.blocks.length)
      const output = session.flush()
      expect(output).toBe(raw)
    })
  }

  it('corpus-full: 全语法块类型映射到编辑器顶层', () => {
    const session = boot(loadCorpus('corpus-full.md'))
    const types = session.editor.document.map((b) => b.type)
    // corpus-full 必含的代表性块类型
    expect(types).toContain('heading')
    expect(types).toContain('paragraph')
    expect(types).toContain('bulletListItem')
    expect(types).toContain('numberedListItem')
    expect(types).toContain('checkListItem')
    expect(types).toContain('quote')
    expect(types).toContain('codeBlock')
    expect(types).toContain('table')
    expect(types).toContain('equationBlock')
    expect(types).toContain('footnoteDef')
    expect(types).toContain('hr')
    expect(types).toContain('customImage')
    expect(types).toContain('htmlTable')
  })

  it('corpus-full: 全块 IR→BN→IR 语义往返序列化逐字一致（适配层无损核心断言）', () => {
    const session = boot(loadCorpus('corpus-full.md'))
    // 逐块：serializeIrBlock(原 IR) === serializeIrBlock(bnBlockToIr(editor 块))
    // 该断言不依赖原文透传，直接验证适配层在所有语法形态上的双向无损性
    for (let i = 0; i < session.parseResult.blocks.length; i++) {
      const ir = session.parseResult.blocks[i]
      const direct = serializeIrBlock(ir)
      const bnBlock = JSON.parse(JSON.stringify(session.editor.document[i])) as BnJsonBlock
      const roundTripped = serializeIrBlock(bnBlockToIr(bnBlock))
      expect(roundTripped, `block ${i} (${ir.kind}) round-trip`).toBe(direct)
    }
  })
})

describe('e2e S2: 编辑单块 diff 只落该块', () => {
  it('corpus-full: 编辑多行段落块（含 lineBreak/sup/sub）→ 其余逐字节不动', () => {
    const raw = loadCorpus('corpus-full.md')
    const session = boot(raw)
    // 第 2 块（index 1）是多行段落（含硬换行形态与上下标的 IR）
    const targetIndex = 1
    const ir = session.parseResult.blocks[targetIndex]
    expect(ir.kind).toBe('paragraph')
    const blockId = session.editor.document[targetIndex].id as string

    // 编辑：在该块 inline 末尾追加文本（经 PM 事务，模拟真实输入路径）
    session.editor.setTextCursorPosition(blockId, 'end')
    session.editor.transact((tr) => {
      tr.insertText('编辑追加')
    })
    sync(session)

    // 期望：body 中该块的原文范围被替换为其序列化结果，其余逐字节不变
    const nextBlock = JSON.parse(JSON.stringify(session.editor.document[targetIndex])) as BnJsonBlock
    const serialized = serializeIrBlock(bnBlockToIr(nextBlock))
    const expectedBody = expectedBodyWithBlockReplaced(session, targetIndex, serialized)
    const output = session.flush()

    // 精确断言前缀（原文锚逐字节）
    const bytePrefix = raw.slice(0, (session.envelope.bom + (session.envelope.frontmatter ?? '')).length + ir.byteStart)
    expect(output.startsWith(bytePrefix)).toBe(true)
    // 精确断言后缀（该块之后的所有块逐字节透传）
    const byteSuffix = raw.slice((session.envelope.bom + (session.envelope.frontmatter ?? '')).length + ir.byteEnd)
    expect(output.endsWith(byteSuffix)).toBe(true)
    // 完整体逐字节（构造期望含 envelope 与块体）
    expect(output).toBe(
      session.envelope.bom + (session.envelope.frontmatter ?? '') + expectedBody
    )
    // 编辑内容确实进入了导出
    expect(output).toContain('编辑追加')
  })

  it('corpus-crlf: CRLF 语料编辑单块 → 编辑块内换行归一 CRLF，其余字节不动', () => {
    const raw = loadCorpus('corpus-crlf.md')
    const session = boot(raw)
    const targetIndex = 1 // 多行段落「第一段文本。\n第二行同段。」
    const ir = session.parseResult.blocks[targetIndex]
    expect(ir.kind).toBe('paragraph')
    const blockId = session.editor.document[targetIndex].id as string

    session.editor.setTextCursorPosition(blockId, 'end')
    session.editor.transact((tr) => {
      tr.insertText('改')
    })
    sync(session)

    const nextBlock = JSON.parse(JSON.stringify(session.editor.document[targetIndex])) as BnJsonBlock
    const serialized = serializeIrBlock(bnBlockToIr(nextBlock))
    const expectedBody = expectedBodyWithBlockReplaced(session, targetIndex, serialized)
    const output = session.flush()
    expect(output).toBe(session.envelope.bom + (session.envelope.frontmatter ?? '') + expectedBody)
    // 导出块内部的 soft 换行必须经 convertEol 归一为 CRLF
    expect(serialized).toContain('\n')
    expect(convertEol(serialized, '\r\n')).not.toBe(serialized)
    expect(output).not.toContain('\n第二行同段改\n') // 不应残留裸 LF 形态错配
    // 其余块的 CRLF 透传字节原样
    expect(output).toContain('> 引用行')
    expect(output).toBe(
      session.envelope.bom + (session.envelope.frontmatter ?? '') + expectedBody
    )
  })
})

describe('e2e S3: undo 恢复透传', () => {
  it('corpus-full: 编辑 → undo → flush 逐字节恢复原文且 dirty 清空', () => {
    const raw = loadCorpus('corpus-full.md')
    const session = boot(raw)
    const targetIndex = 1
    const blockId = session.editor.document[targetIndex].id as string

    session.editor.setTextCursorPosition(blockId, 'end')
    session.editor.transact((tr) => {
      tr.insertText('将被撤销')
    })
    sync(session)
    expect(session.fidelity.dirty.size).toBeGreaterThan(0)

    const undone = session.editor.undo()
    expect(undone).toBe(true)
    sync(session)

    const output = session.flush()
    expect(output).toBe(raw)
    // baseline 命中 → dirty 集合清空（清单 §2.4 步骤 5 语义）
    expect(session.fidelity.dirty.size).toBe(0)
  })

  it('corpus-full: 编辑 → flush → 再编辑 → undo 两次 → 仍逐字节恢复', () => {
    const raw = loadCorpus('corpus-full.md')
    const session = boot(raw)
    const targetIndex = 1
    const blockId = session.editor.document[targetIndex].id as string

    session.editor.setTextCursorPosition(blockId, 'end')
    session.editor.transact((tr) => {
      tr.insertText('第一次')
    })
    sync(session)
    session.flush()

    session.editor.transact((tr) => {
      tr.insertText('第二次')
    })
    sync(session)

    session.editor.undo()
    sync(session)
    session.editor.undo()
    sync(session)

    const output = session.flush()
    expect(output).toBe(raw)
  })
})

describe('e2e S4: 块重排/插入/删除未编辑块不动', () => {
  it('重排：移动未编辑块 → 该块原文透传且相对字节不动', () => {
    const raw = loadCorpus('corpus-full.md')
    const session = boot(raw)
    // 移动第 3 块（## 标题二）向上一位
    const movingIndex = 2
    const irMoving = session.parseResult.blocks[movingIndex]
    const blockId = session.editor.document[movingIndex].id as string
    session.editor.moveBlocksUp(blockId)
    sync(session)

    const output = session.flush()
    // 被移动块与受影响邻块的原文逐字节在场（透传而非重导出归一）
    expect(output).toContain(irMoving.rawText)
    for (const ir of session.parseResult.blocks) {
      if (ir.kind === 'htmlTable' || ir.kind === 'codeBlock') {
        // 取最具重导出风险的 verbatim 块做代表
        expect(output).toContain(ir.rawText)
      }
    }
    // 移动后 undo 回原序 → 完全恢复字节
    session.editor.undo()
    sync(session)
    expect(session.flush()).toBe(raw)
  })

  it('插入：新块走全新导出，既有未编辑块逐字节不动', () => {
    const raw = loadCorpus('corpus-full.md')
    const session = boot(raw)
    const referenceId = session.editor.document[0].id as string
    session.editor.insertBlocks(
      [{ type: 'paragraph', content: '全新插入段落' } as never],
      referenceId,
      'after'
    )
    sync(session)

    const output = session.flush()
    expect(output).toContain('全新插入段落')
    // 全部原始块原文透传
    for (const ir of session.parseResult.blocks) {
      expect(output).toContain(ir.rawText)
    }
    // 首块原文仍在文档头部原位（插入其后不打乱前块字节）
    expect(output.indexOf(session.parseResult.blocks[0].rawText)).toBeLessThan(output.indexOf('全新插入段落'))

    session.editor.undo()
    sync(session)
    expect(session.flush()).toBe(raw)
  })

  it('删除：移除未编辑块 → 其余块原文透传不动；undo 删除 → 字节恢复', () => {
    const raw = loadCorpus('corpus-full.md')
    const session = boot(raw)
    const victimIndex = 2
    const victimIr = session.parseResult.blocks[victimIndex]
    const victimId = session.editor.document[victimIndex].id as string
    session.editor.removeBlocks([victimId])
    sync(session)

    const output = session.flush()
    // 被删块原文不再出现
    expect(output).not.toContain(victimIr.rawText)
    // 其余原始块逐字节透传（抽查代表性 verbatim 块）
    for (let i = 0; i < session.parseResult.blocks.length; i++) {
      if (i === victimIndex) continue
      const ir = session.parseResult.blocks[i]
      if (ir.kind === 'htmlTable' || ir.kind === 'codeBlock' || ir.kind === 'footnoteDef') {
        expect(output).toContain(ir.rawText)
      }
    }

    // undo 恢复删除（spike 实证恢复原 id）→ 字节完全恢复
    session.editor.undo()
    sync(session)
    expect(session.flush()).toBe(raw)
  })

  it('重复 id（复制粘贴场景实证）：binding key 唯一且内容正确的块各自保真', () => {
    const raw = loadCorpus('corpus-full.md')
    const session = boot(raw)
    // spike Q2 实证：insertBlocks 显式传入已存在 id → 静默重复（复制粘贴的本质形态）
    const dupSource = session.editor.document[0]
    const dupCopy = JSON.parse(JSON.stringify(dupSource)) as BnJsonBlock
    const insertAfter = session.editor.document[session.editor.document.length - 1].id as string
    session.editor.insertBlocks([dupCopy as never], insertAfter, 'after')
    sync(session)

    // 副本拿到唯一 key（首现原 id、复现加序号后缀），不触发 fidelity 重复 key 崩溃
    const keys = session.currentKeys
    expect(new Set(keys).size).toBe(keys.length)

    const output = session.flush()
    // 原块逐字节透传（首现绑定原文锚）
    expect(output).toContain(session.parseResult.blocks[0].rawText)
    // 副本内容导出存在于输出（同形态文本至少出现两次——原透传 + 副本导出）
    const firstText = session.parseResult.blocks[0].rawText.trim().slice(0, 12)
    const occurrences = output.split(firstText).length - 1
    expect(occurrences).toBeGreaterThanOrEqual(2)

    // 编辑副本所在位置块（按 binding key 对齐）不影响原块透传
    session.editor.undo()
    sync(session)
    expect(session.flush()).toBe(raw)
  })
})

describe('e2e S5: frontmatter 不动 body', () => {
  it('corpus-full: envelope 通道保 frontmatter 逐字节，编辑 body 块后 fm 原样', () => {
    const raw = loadCorpus('corpus-full.md')
    const session = boot(raw)
    expect(session.envelope.frontmatter).not.toBeNull()
    const fmBytes = session.envelope.frontmatter as string
    expect(raw.startsWith(fmBytes)).toBe(true)

    // 无编辑：输出以 fm 原文开头
    expect(session.flush().startsWith(fmBytes)).toBe(true)

    // 编辑 body 块后：fm 仍然逐字节不动
    const blockId = session.editor.document[0].id as string
    session.editor.setTextCursorPosition(blockId, 'end')
    session.editor.transact((tr) => {
      tr.insertText('fmtest')
    })
    sync(session)
    const output = session.flush()
    expect(output.startsWith(fmBytes)).toBe(true)
    expect(output).toContain('fmtest')
  })

  it('frontmatter 不参与 body tiling：envelope.body 即 fm 之后的原文', () => {
    const raw = loadCorpus('corpus-full.md')
    const session = boot(raw)
    const fmLen = (session.envelope.frontmatter ?? '').length + session.envelope.bom.length
    expect(raw.slice(fmLen)).toBe(session.envelope.body)
  })
})

describe('e2e S4 补充: 有损语料 B 类块编辑（清单 §2.4 步骤 4）', () => {
  it('corpus-lossy: 编辑混合标记列表块 → 仅该块归一输出，其余块逐字节不动', () => {
    const raw = loadCorpus('corpus-lossy.md')
    const session = boot(raw)
    // 找到混合标记列表块（- 星号项/+ 加号项/* 乘号项 所在的顶层 listItem）
    const listIndex = session.parseResult.blocks.findIndex(
      (b) => b.kind === 'listItem' && b.rawText.includes('星号项')
    )
    expect(listIndex).toBeGreaterThan(-1)
    const blockId = session.editor.document[listIndex].id as string

    session.editor.setTextCursorPosition(blockId, 'end')
    session.editor.transact((tr) => {
      tr.insertText('改')
    })
    sync(session)

    const output = session.flush()
    // 该块之后的所有原始块逐字节透传（抽查代表性 verbatim 风险块）
    const victimIr = session.parseResult.blocks[listIndex]
    const afterVictim = session.parseResult.blocks.slice(listIndex + 1)
    for (const ir of afterVictim) {
      // 波浪线围栏/参考式链接等「不识别」块是纯文本块，未编辑必须逐字节透传
      if (ir.rawText.includes('~~~') || ir.rawText.includes('[ref1]') || ir.rawText.includes('my img.png')) {
        expect(output).toContain(ir.rawText)
      }
    }
    // 该块之前不受影响
    const beforeBody = session.envelope.body.slice(0, victimIr.byteStart)
    const bodyOut = output.slice((session.envelope.bom + (session.envelope.frontmatter ?? '')).length)
    expect(bodyOut.startsWith(beforeBody)).toBe(true)
    // undo 恢复透传
    session.editor.undo()
    sync(session)
    expect(session.flush()).toBe(raw)
  })

  it('corpus-lossy: 无编辑字节恒等（含全部不识别语法的透传底线）', () => {
    const raw = loadCorpus('corpus-lossy.md')
    const session = boot(raw)
    expect(session.flush()).toBe(raw)
  })
})

describe('GFM alert（高亮块/callout）端到端', () => {
  const ALERT_DOC = '前置段落。\n\n> [!TIP]\n> 技巧内容第一行\n> 技巧内容第二行\n\n后续段落。\n'

  it('导入即识别为 callout 块（alertType 保留小写原文类型）', () => {
    const session = boot(ALERT_DOC)
    const types = session.editor.document.map((b) => b.type)
    expect(types).toEqual(['paragraph', 'callout', 'paragraph'])
    expect((session.editor.document[1].props as { alertType?: string }).alertType).toBe('tip')
  })

  it('无编辑 flush 逐字节恒等（fidelity 透传底线）', () => {
    const session = boot(ALERT_DOC)
    expect(session.flush()).toBe(ALERT_DOC)
  })

  it('IR→BN→IR 语义往返序列化逐字一致', () => {
    const session = boot(ALERT_DOC)
    const bnBlock = JSON.parse(JSON.stringify(session.editor.document[1])) as BnJsonBlock
    expect(serializeIrBlock(bnBlockToIr(bnBlock))).toBe('> [!TIP]\n> 技巧内容第一行\n> 技巧内容第二行')
  })

  it('编辑内容行 → 仅该块归一输出 GFM alert 形态，其余块逐字节不动', () => {
    const session = boot(ALERT_DOC)
    const blockId = session.editor.document[1].id as string
    session.editor.setTextCursorPosition(blockId, 'end')
    session.editor.transact((tr) => {
      tr.insertText('编辑追加')
    })
    sync(session)
    const output = session.flush()
    expect(output).toContain('> [!TIP]\n')
    expect(output).toContain('编辑追加')
    expect(output.startsWith('前置段落。')).toBe(true)
    expect(output.endsWith('后续段落。\n')).toBe(true)
    expect(output).not.toContain('> [!TIP] 技巧内容')
  })

  it('alertType props 修改（类型切换）→ 标记行随类型改写', () => {
    const session = boot(ALERT_DOC)
    session.editor.updateBlock(session.editor.document[1], { props: { alertType: 'caution' } } as never)
    sync(session)
    const output = session.flush()
    expect(output).toContain('> [!CAUTION]\n')
    expect(output).toContain('技巧内容第一行')
  })
})

describe('inlineCode 裁定实证（修正案遗留）', () => {
  it('原子 inline：相邻 inlineCode 边界保持（mark 方案会合并）', () => {
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [
        {
          type: 'paragraph',
          content: [
            { type: 'inlineCode', content: 'a' },
            { type: 'inlineCode', content: 'b' }
          ]
        } as never
      ]
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)
    const content = editor.document[0].content as { type: string; content?: string }[]
    const atoms = content.filter((c) => c.type === 'inlineCode')
    expect(atoms.length).toBe(2)
    expect(atoms[0].content).toBe('a')
    expect(atoms[1].content).toBe('b')
  })

  it('原子 inline：编辑后导出字节精确（含反引号经围栏升级规则）', () => {
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [
        {
          type: 'paragraph',
          content: [{ type: 'inlineCode', content: 'has `tick` inside' }]
        } as never
      ]
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)
    const block = JSON.parse(JSON.stringify(editor.document[0])) as BnJsonBlock
    const ir = bnBlockToIr(block)
    const serialized = serializeIrBlock(ir)
    // 内容含单反引号 → 双反引号围栏 + 空格填充（getCodeSpanDelimiter 规则），字节内容原样
    expect(serialized).toBe('`` has `tick` inside ``')
  })

  it('原子 inline：边界输入不吸收相邻文本（与 mark 的合并语义对照）', () => {
    const editor = BlockNoteEditor.create({
      schema,
      initialContent: [
        {
          type: 'paragraph',
          content: [{ type: 'inlineCode', content: 'ab' }]
        } as never
      ]
    }) as unknown as BlockNoteEditor
    enablePlugins(editor)
    editor.setTextCursorPosition(editor.document[0].id as string, 'end')
    editor.transact((tr) => {
      tr.insertText('c')
    })
    const content = editor.document[0].content as { type: string; text?: string; content?: string }[]
    // 尾输入落在原子之外的 plain text，不污染代码字节
    const atom = content.find((c) => c.type === 'inlineCode')
    expect(atom?.content).toBe('ab')
    const last = content[content.length - 1]
    expect(last.type).toBe('text')
    expect(last.text).toBe('c')
  })

  it('对照组：PM code mark 相邻两 span 自动合并（裁定证据）', () => {
    // 默认 schema（无 inlineCode 原子）下，相邻 code mark 文本被 PM 合并为单文本节点
    const editor = BlockNoteEditor.create({
      initialContent: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'a', styles: { code: true } },
            { type:'text', text: 'b', styles: { code: true } }
          ]
        }
      ]
    })
    const content = editor.document[0].content as { type: string; text?: string }[]
    expect(content.length).toBe(1)
    expect(content[0].text).toBe('ab')
  })
})
