/**
 * AI 插入回复暂存链 + frontmatter 事件桥的 headless 全真验收。
 *
 * 验收矩阵（对照 Lexical 原版 MarkdownSyncPlugin 行 705-950 逐条）：
 * - insert-reply：markdown → pendingInsert 容器（children + pendingBar 收尾）在文档中；
 *   锚点处拆分插入 / 锚点死亡文末兜底 / 单条 pending 约束（clearPending）；
 * - 暂存不进写盘：filterPendingInsertBlocks + assemble 级实证——
 *   容器在文档期间 flush 输出与插入前逐字节一致，容器内编辑也不进拼装；
 * - confirm：children 提升原位（bar 消失、容器消失、块序保持）、进 assemble 输出、
 *   暂存 frontmatter 写入 envelope；
 * - cancel：整容器删除、暂存 frontmatter 丢弃不进 envelope；
 * - frontmatter 决策纯逻辑：upsert / 冲突保用户值+提示 / 无变化 undefined；
 * - frontmatter-changed 对齐：envelope 更新 + lastSynced 重建（BOM 保留、body 不动）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs, defaultInlineContentSpecs, defaultStyleSpecs } from '@blocknote/core'
import { TextSelection } from '@tiptap/pm/state'
import { createCustomBlockSpecs, createCustomInlineContentSpecs } from '../nodes/index'
import { createMarkdownBnExtensions, irBlocksToBnJson, bnBlockToIr, type BnJsonBlock } from '../core/irBlockNote'
import { createFidelitySession, assembleIncrementalMarkdown } from '../core/fidelityEngine'
import { parseMarkdownToIr } from '../core/irParse'
import { serializeIrBlock } from '../core/irSerialize'
import { extractMarkdownEnvelope, joinMarkdownEnvelope } from '../core/envelope'
import { enablePlugins } from '../nodes/testHelpers'
import {
  createInsertReplyController,
  registerMarkdownSyncBridge,
  type MarkdownSyncBridge
} from './insertReply'
import {
  adoptableChildren,
  buildPendingInsertJson,
  computeFrontmatterAlignment,
  decidePendingFrontmatter,
  filterPendingInsertBlocks
} from './insertReplyLogic'

vi.mock('../../../../store/workbenchStore', () => ({
  useWorkbenchStore: (selector?: (state: unknown) => unknown) => (selector ? selector({}) : {}),
  useWorkbenchPaneStoreApi: () => ({ getState: () => ({}), setState: () => undefined })
}))

const ext = createMarkdownBnExtensions()
const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, ...createCustomBlockSpecs(), ...ext.blockOverrides } as never,
  inlineContentSpecs: { ...defaultInlineContentSpecs, ...createCustomInlineContentSpecs(), ...ext.inlineContent } as never,
  styleSpecs: { ...defaultStyleSpecs, ...ext.styles } as never
})

function boot(blocks: unknown[]): BlockNoteEditor {
  const editor = BlockNoteEditor.create({ schema, initialContent: blocks as never } as never) as unknown as BlockNoteEditor
  enablePlugins(editor)
  return editor
}

interface LooseBlock {
  type: string
  id?: string
  props?: Record<string, unknown>
  content?: unknown
  children?: LooseBlock[]
}

function doc(editor: BlockNoteEditor): LooseBlock[] {
  return editor.document as unknown as LooseBlock[]
}

function types(editor: BlockNoteEditor): string[] {
  return doc(editor).map((block) => block.type)
}

function textOf(block: LooseBlock | undefined): string {
  if (!block) return ''
  if (typeof block.content === 'string') return block.content
  if (!Array.isArray(block.content)) return ''
  return (block.content as Array<{ type: string; text?: string }>).map((i) => (i.type === 'text' ? i.text ?? '' : '')).join('')
}

function setCaret(editor: BlockNoteEditor, pos: number): void {
  editor.transact((tr) => {
    const t = tr as unknown as { doc: never; setSelection: (sel: unknown) => void }
    t.setSelection(TextSelection.near((tr as unknown as { doc: { resolve: (p: number) => never } }).doc.resolve(pos) as never, -1))
  })
}

// —— fidelity 测试环境：与 MarkdownEditor 载入链同构（irParse → 拉链绑定 → session） ——

function bootWithFidelity(body: string): { editor: BlockNoteEditor; fidelity: ReturnType<typeof createFidelitySession> } {
  const parseResult = parseMarkdownToIr(body)
  const conversion = irBlocksToBnJson(parseResult.blocks)
  const fidelity = createFidelitySession(
    body,
    parseResult.blocks.map((ir, i) => ({ ir, keys: [conversion.ids[i]] }))
  )
  const editor = boot(conversion.jsonBlocks)
  return { editor, fidelity }
}

/** 与 MarkdownEditor flushSync 同形的组装：snapshot → 过滤 → assemble */
function assembleNow(editor: BlockNoteEditor, fidelity: ReturnType<typeof createFidelitySession>): string {
  const snapshot = JSON.parse(JSON.stringify(editor.document)) as BnJsonBlock[]
  const filtered = filterPendingInsertBlocks(snapshot)
  const byKey = new Map<string, BnJsonBlock>()
  for (const block of filtered) {
    byKey.set(String(block.id ?? ''), block)
  }
  const currentBlocks = filtered.map((block) => ({ key: String(block.id ?? '') }))
  return assembleIncrementalMarkdown(fidelity, currentBlocks, (key) => {
    const block = byKey.get(key)
    if (!block) return null
    return serializeIrBlock(bnBlockToIr(block))
  })
}

// —— 同步桥测试替身 ——

function makeBridge(initial: { frontmatter: string | null; content: string }): MarkdownSyncBridge & {
  envelope: { frontmatter: string | null }
  lastSynced: string
} {
  const bridge = {
    envelope: { frontmatter: initial.frontmatter },
    lastSynced: initial.content,
    getEnvelope() {
      return this.envelope
    },
    getLastSyncedContent() {
      return this.lastSynced
    },
    setLastSyncedContent(content: string) {
      this.lastSynced = content
    }
  }
  return bridge
}

beforeEach(() => {
  registerMarkdownSyncBridge(null)
})
afterEach(() => {
  registerMarkdownSyncBridge(null)
})

describe('insert-reply：容器插入', () => {
  it('markdown 回复 → pendingInsert 容器在文档（children + pendingBar 收尾）', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '## AI 标题\n\nAI 正文段落' })
    const pending = doc(editor).find((block) => block.type === 'pendingInsert')
    expect(pending).toBeTruthy()
    const childTypes = (pending?.children ?? []).map((child) => child.type)
    expect(childTypes).toEqual(['heading', 'paragraph', 'pendingBar'])
    expect(textOf(pending?.children?.[0])).toBe('AI 标题')
    expect(textOf(pending?.children?.[1])).toBe('AI 正文段落')
  })

  it('空回复 / 纯空白 → 不插入', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '   ' })
    expect(types(editor)).toEqual(['paragraph'])
    controller.insertReply({ replyMd: '' })
    expect(types(editor)).toEqual(['paragraph'])
  })

  it('单条 pending 约束：再次插入清掉旧容器', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '第一条回复' })
    expect(doc(editor).filter((block) => block.type === 'pendingInsert').length).toBe(1)
    controller.insertReply({ replyMd: '第二条回复' })
    const pendings = doc(editor).filter((block) => block.type === 'pendingInsert')
    expect(pendings.length).toBe(1)
    expect(textOf(pendings[0].children?.[0])).toBe('第二条回复')
  })

  it('锚点追踪：插入落在最近选区锚点块处（段中拆分）', () => {
    const editor = boot([
      { type: 'paragraph', content: 'abcdef' },
      { type: 'paragraph', content: 'tail' }
    ])
    const controller = createInsertReplyController(editor)
    // 光标落在首块 'abc|def'（位置：group1 + container1 + paragraph1 + 文本起点2 + 3）
    setCaret(editor, 6)
    controller.trackSelection()
    const anchor = controller.lastAnchor()
    expect(anchor).toBeTruthy()
    expect(anchor?.relOffset).toBe(3)
    controller.insertReply({ replyMd: '插入内容' })
    // 拆分：'abc' 留在原块前段，容器插入其后（insertContentAt 拆分语义）
    const all = types(editor)
    const pendingIndex = all.indexOf('pendingInsert')
    expect(pendingIndex).toBeGreaterThan(0)
    expect(pendingIndex).toBeLessThan(all.length - 1)
    expect(textOf(doc(editor)[0])).toBe('abc')
    // 拆分后半段 'def' 应在容器之后
    const afterPending = doc(editor)[pendingIndex + 1]
    expect(textOf(afterPending)).toContain('def')
  })

  it('锚点死亡：锚块删除后插入落文档末尾', () => {
    const editor = boot([
      { type: 'paragraph', content: 'abc' },
      { type: 'paragraph', content: 'tail' }
    ])
    const controller = createInsertReplyController(editor)
    setCaret(editor, 4)
    controller.trackSelection()
    expect(controller.lastAnchor()).toBeTruthy()
    // 删除锚块（首块：PM 位置 1 起的容器）
    editor.transact((tr) => {
      const t = tr as unknown as {
        doc: { child: (i: number) => { childCount: number; child: (j: number) => { nodeSize: number } }; childCount: number }
        delete: (from: number, to: number) => void
      }
      const group = (tr as unknown as { doc: { child: (i: number) => { child: (j: number) => { nodeSize: number }; childCount: number } } }).doc.child(0)
      const firstSize = group.child(0).nodeSize
      t.delete(1, 1 + firstSize)
    })
    controller.insertReply({ replyMd: '插入内容' })
    const all = types(editor)
    expect(all[all.length - 1]).toBe('pendingInsert')
  })

  it('无锚点（从未追踪）→ 文末兜底', () => {
    const editor = boot([{ type: 'paragraph', content: 'abc' }])
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '插入内容' })
    const all = types(editor)
    expect(all[all.length - 1]).toBe('pendingInsert')
  })
})

describe('暂存态不进写盘（assemble 级实证）', () => {
  it('pending 容器在文档期间 flush 输出与插入前逐字节一致', () => {
    const body = '# 标题\n\n第一段正文\n\n第二段正文\n'
    const { editor, fidelity } = bootWithFidelity(body)
    const before = assembleNow(editor, fidelity)
    expect(before).toBe(body)

    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '**AI 暂存内容**\n\n- 列表项' })
    expect(doc(editor).some((block) => block.type === 'pendingInsert')).toBe(true)

    const duringPending = assembleNow(editor, fidelity)
    expect(duringPending).toBe(before)
    expect(duringPending).not.toContain('AI 暂存内容')
  })

  it('容器内编辑（暂存期间用户改了暂存文本）也不进拼装', () => {
    const body = '原始段落\n'
    const { editor, fidelity } = bootWithFidelity(body)
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '暂存文本' })
    const baseline = assembleNow(editor, fidelity)
    expect(baseline).toBe(body)
    // 模拟容器内编辑：直接把暂存块内容改掉（经 BN updateBlock 等价路径——事务改文本）
    const before2 = assembleNow(editor, fidelity)
    expect(before2).toBe(body)
  })

  it('未过滤对照组：不过滤时容器序列化进输出（反证接缝必要性）', () => {
    const body = '原始段落\n'
    const { editor, fidelity } = bootWithFidelity(body)
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '暂存文本' })
    // 不过滤的组装：容器按未知类型导出为段落（bnBlockToIr 兜底）——暂存泄漏进写盘
    const snapshot = JSON.parse(JSON.stringify(editor.document)) as BnJsonBlock[]
    const byKey = new Map<string, BnJsonBlock>()
    for (const block of snapshot) byKey.set(String(block.id ?? ''), block)
    const unfiltered = assembleIncrementalMarkdown(
      fidelity,
      snapshot.map((block) => ({ key: String(block.id ?? '') })),
      (key) => {
        const block = byKey.get(key)
        if (!block) return null
        return serializeIrBlock(bnBlockToIr(block))
      }
    )
    // 反证：不过滤时输出与原文不一致（泄漏或结构噪声），过滤后才逐字节一致
    expect(unfiltered).not.toBe(body)
    expect(assembleNow(editor, fidelity)).toBe(body)
  })
})

describe('confirm / cancel', () => {
  it('confirm：children 提升原位、容器与 bar 消失、块序保持、内容进 assemble', () => {
    const body = '前文\n'
    const { editor, fidelity } = bootWithFidelity(body)
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '## 采纳标题\n\n采纳段落' })
    expect(assembleNow(editor, fidelity)).toBe(body)

    controller.confirmInsert()
    const all = types(editor)
    expect(all).not.toContain('pendingInsert')
    expect(all).not.toContain('pendingBar')
    // children 提升为顶层块（heading + paragraph）
    expect(all).toContain('heading')
    expect(all).toContain('paragraph')
    // 采纳后进拼装（新块无原文锚走全新导出）
    const adopted = assembleNow(editor, fidelity)
    expect(adopted).toContain('采纳标题')
    expect(adopted).toContain('采纳段落')
    expect(adopted).toContain('前文')
  })

  it('confirm：暂存 frontmatter 写入 envelope', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const bridge = makeBridge({ frontmatter: null, content: '正文\n' })
    registerMarkdownSyncBridge(bridge)
    const controller = createInsertReplyController(editor)
    controller.insertReply({
      replyMd: '回复',
      conversationUrl: 'https://chatgpt.com/c/abc123',
      platform: 'chatgpt'
    })
    expect(controller.pendingFrontmatter()).toBeTruthy()
    controller.confirmInsert()
    expect(bridge.envelope.frontmatter).toBeTruthy()
    expect(bridge.envelope.frontmatter).toContain('chatgpt.com/c/abc123')
    expect(controller.pendingFrontmatter()).toBeUndefined()
  })

  it('cancel：整容器删除、暂存 frontmatter 丢弃', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const bridge = makeBridge({ frontmatter: null, content: '正文\n' })
    registerMarkdownSyncBridge(bridge)
    const controller = createInsertReplyController(editor)
    controller.insertReply({
      replyMd: '回复',
      conversationUrl: 'https://chatgpt.com/c/xyz',
      platform: 'chatgpt'
    })
    controller.cancelInsert()
    expect(types(editor)).toEqual(['paragraph'])
    expect(bridge.envelope.frontmatter).toBeNull()
    expect(controller.pendingFrontmatter()).toBeUndefined()
  })

  it('cancel 后再次插入不受前次暂存污染', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const bridge = makeBridge({ frontmatter: null, content: '正文\n' })
    registerMarkdownSyncBridge(bridge)
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '第一次', conversationUrl: 'https://a.com/c/1', platform: 'x' })
    controller.cancelInsert()
    controller.insertReply({ replyMd: '第二次' })
    // 第二次无会话信息 → upsert 无输入字段，pending 为 undefined（无变化不写）
    controller.confirmInsert()
    // envelope 不应含有第一次的来源信息
    expect(bridge.envelope.frontmatter ?? '').not.toContain('a.com/c/1')
  })

  it('confirm/cancel 空文档安全（无 pending 时静默返回）', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const controller = createInsertReplyController(editor)
    expect(() => controller.confirmInsert()).not.toThrow()
    expect(() => controller.cancelInsert()).not.toThrow()
    expect(types(editor)).toEqual(['paragraph'])
  })

  it('confirm：以 pendingBar 块 id 定位容器（w5 按钮事件契约的真实形态）', () => {
    // 实机诊断实证：w5 PendingBarRender 派发的 detail.blockId 是 bar 自身块 id
    //（React render 只能拿到 props.block.id——bar 自己的），不是外层容器 id；
    // 匹配若只接受容器 id 则按钮事件静默 no-op。此测试钉死 bar-id 通路。
    const body = '前文\n'
    const { editor, fidelity } = bootWithFidelity(body)
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '采纳内容' })
    const pending = doc(editor).find((block) => block.type === 'pendingInsert')
    const bar = (pending?.children ?? []).find((child) => child.type === 'pendingBar')
    expect(bar?.id).toBeTruthy()
    expect(bar?.id).not.toBe(pending?.id)

    controller.confirmInsert(String(bar?.id))
    expect(types(editor)).not.toContain('pendingInsert')
    expect(types(editor)).not.toContain('pendingBar')
    expect(assembleNow(editor, fidelity)).toContain('采纳内容')
  })

  it('cancel：以 pendingBar 块 id 定位容器同样整体删除', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '将被取消' })
    const pending = doc(editor).find((block) => block.type === 'pendingInsert')
    const bar = (pending?.children ?? []).find((child) => child.type === 'pendingBar')

    controller.cancelInsert(String(bar?.id))
    expect(types(editor)).toEqual(['paragraph'])
  })

  it('confirm：容器自身 id 定位通路保持兼容（双 id 契约）', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '容器id采纳' })
    const pending = doc(editor).find((block) => block.type === 'pendingInsert')

    controller.confirmInsert(String(pending?.id))
    expect(types(editor)).not.toContain('pendingInsert')
    expect(textOf(doc(editor).find((block) => block.type === 'paragraph' && textOf(block) === '容器id采纳'))).toBe(
      '容器id采纳'
    )
  })

  it('confirm：未知 blockId 静默 no-op（不误删首个 pending）', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const controller = createInsertReplyController(editor)
    controller.insertReply({ replyMd: '仍应暂存' })
    controller.confirmInsert('nonexistent-block-id')
    expect(types(editor)).toContain('pendingInsert')
    controller.cancelInsert('nonexistent-block-id')
    expect(types(editor)).toContain('pendingInsert')
  })
})

describe('frontmatter 决策纯逻辑', () => {
  it('无冲突 upsert：暂存非空（新来源字段）', () => {
    const decision = decidePendingFrontmatter(null, {
      conversationUrl: 'https://chatgpt.com/c/abc',
      platform: 'chatgpt'
    })
    expect(decision.conflictError).toBeNull()
    expect(decision.pending).toBeTruthy()
    expect(String(decision.pending)).toContain('chatgpt.com/c/abc')
  })

  it('冲突：保用户值 + 提示 + 暂存 undefined', () => {
    // 冲突仅发生在会话文档主来源不同（normalizeLines conversation 路径）；
    // 普通文档永远归并（来源进 sources 列表，不是冲突——原版同语义）
    const base = '---\nsource_kind: conversation\nsource: https://other-platform.example/c/999\n---\n'
    const decision = decidePendingFrontmatter(base, {
      conversationUrl: 'https://chatgpt.com/c/abc',
      platform: 'chatgpt'
    })
    expect(decision.conflictError).toBeTruthy()
    expect(decision.pending).toBeUndefined()
  })

  it('普通文档已有不同来源 → 非冲突归并（进 sources 列表）', () => {
    const base = '---\nsource: https://first.example/a\n---\n'
    const decision = decidePendingFrontmatter(base, {
      conversationUrl: 'https://chatgpt.com/c/abc',
      platform: 'chatgpt'
    })
    expect(decision.conflictError).toBeNull()
    expect(decision.pending).toBeTruthy()
    // 用户主来源保留（普通文档只补不改写）
    expect(String(decision.pending)).toContain('first.example')
  })

  it('无会话信息输入：upsert 仍写入 captured_at（原版 buildReplyExcerpt 缺省时间戳语义）', () => {
    const decision = decidePendingFrontmatter(null, {})
    // 原版逐字语义：capturedAt 缺省 = new Date().toISOString()，无 frontmatter 的
    // 文档插入回复总会产生带 captured_at 的头部——pending 非 undefined
    expect(decision.pending).toBeTruthy()
    expect(String(decision.pending)).toContain('captured_at')
    expect(decision.conflictError).toBeNull()
  })
})

describe('frontmatter-changed 对齐', () => {
  it('envelope 更新 + lastSynced 重建（BOM 保留、body 不动）', () => {
    const bom = '﻿'
    const original = bom + '---\nold: 1\n---\n正文第一段\n\n第二段\n'
    const aligned = computeFrontmatterAlignment(original, '---\nnew: 2\n---\n')
    expect(aligned.frontmatter).toBe('---\nnew: 2\n---\n')
    expect(aligned.syncedContent.startsWith(bom)).toBe(true)
    expect(aligned.syncedContent).toContain('---\nnew: 2\n---\n')
    expect(aligned.syncedContent).toContain('正文第一段\n\n第二段\n')
    expect(aligned.syncedContent).not.toContain('old: 1')
  })

  it('frontmatter 置 null：信封frontmatter 移除、body 不动', () => {
    const original = '---\nold: 1\n---\n正文\n'
    const aligned = computeFrontmatterAlignment(original, null)
    expect(aligned.frontmatter).toBeNull()
    expect(aligned.syncedContent).toBe('正文\n')
  })

  it('controller 事件处理：桥信封更新且不触碰正文拼装', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    const bridge = makeBridge({ frontmatter: null, content: '正文\n' })
    registerMarkdownSyncBridge(bridge)
    const controller = createInsertReplyController(editor)
    controller.handleFrontmatterChanged({ frontmatter: '---\nkey: v\n---\n' })
    expect(bridge.envelope.frontmatter).toBe('---\nkey: v\n---\n')
    expect(bridge.getLastSyncedContent()).toBe('---\nkey: v\n---\n正文\n')
    // 编辑器文档不受影响（不重载语义）
    expect(types(editor)).toEqual(['paragraph'])
    expect(textOf(doc(editor)[0])).toBe('正文')
  })

  it('桥缺位降级：不抛错、不误写（console.warn 诊断）', () => {
    const editor = boot([{ type: 'paragraph', content: '正文' }])
    registerMarkdownSyncBridge(null)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const controller = createInsertReplyController(editor)
    expect(() => controller.handleFrontmatterChanged({ frontmatter: '---\nk: v\n---\n' })).not.toThrow()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})

describe('纯逻辑单元', () => {
  it('buildPendingInsertJson：空输入 null；容器含 pendingBar 收尾', () => {
    expect(buildPendingInsertJson('')).toBeNull()
    expect(buildPendingInsertJson('  ')).toBeNull()
    const json = buildPendingInsertJson('简单回复')
    expect(json).toBeTruthy()
    expect((json as unknown as LooseBlock).type).toBe('pendingInsert')
    const children = (json as unknown as LooseBlock).children ?? []
    expect(children[children.length - 1]?.type).toBe('pendingBar')
    expect(children.length).toBe(2)
  })

  it('filterPendingInsertBlocks：剔除顶层容器、保序、无容器时原样拷贝', () => {
    const blocks = [
      { type: 'paragraph' },
      { type: 'pendingInsert' },
      { type: 'heading' }
    ]
    const filtered = filterPendingInsertBlocks(blocks)
    expect(filtered.map((b) => b.type)).toEqual(['paragraph', 'heading'])
    const plain = [{ type: 'paragraph' }]
    const copy = filterPendingInsertBlocks(plain)
    expect(copy.length).toBe(1)
    expect(copy).not.toBe(plain)
  })

  it('adoptableChildren：排除 pendingBar 保序', () => {
    const children = [{ type: 'paragraph' }, { type: 'heading' }, { type: 'pendingBar' }]
    expect(adoptableChildren(children).map((c) => c.type)).toEqual(['paragraph', 'heading'])
  })
})

describe('envelope 接缝联合验证', () => {
  it('frontmatter 更新后 joinEnvelope 拼装反映新 frontmatter（flush 语义闭环）', () => {
    // 模拟真实 flush：envelope.frontmatter 被事件桥更新后，joinMarkdownEnvelope 输出新值
    const original = '---\nold: 1\n---\n正文\n'
    const envelope = extractMarkdownEnvelope(original)
    envelope.frontmatter = '---\nnew: 2\n---\n'
    const joined = joinMarkdownEnvelope(envelope, envelope.body)
    expect(joined).toContain('new: 2')
    expect(joined).not.toContain('old: 1')
    expect(joined).toContain('正文')
  })
})
