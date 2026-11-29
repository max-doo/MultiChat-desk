/**
 * 保真引擎 + envelope 单测（kernel 无关，fake 块 + mock serializeOne 驱动）。
 * 场景对齐清单 §2.4 验收步骤的逻辑版。
 */
import { describe, expect, it } from 'vitest'
import {
  extractMarkdownEnvelope,
  joinMarkdownEnvelope,
  convertEol,
  detectDominantEol,
  parseMarkdownWithFrontmatter
} from './envelope'
import {
  assembleIncrementalMarkdown,
  createFidelitySession,
  type FidelityCurrentBlock,
  type FidelityInitBlock,
  type FidelitySession
} from './fidelityEngine'
import type { IrBlock } from './irTypes'

// —— 测试辅助 ——

type FakeSpec = { kind: IrBlock['kind']; raw: string; gap: string; keys: string[] }

function fakeIr(kind: IrBlock['kind'], rawText: string, gapBefore: string): FidelityInitBlock['ir'] {
  return { kind, rawText, gapBefore, byteStart: 0, byteEnd: rawText.length } as FidelityInitBlock['ir']
}

/** 由块规格构造 tiling 后的 body 与初始化条目 */
function buildFixture(specs: FakeSpec[], trailingGap = ''): { body: string; init: FidelityInitBlock[] } {
  let body = ''
  const init: FidelityInitBlock[] = []
  for (const spec of specs) {
    body += spec.gap + spec.raw
    init.push({ ir: fakeIr(spec.kind, spec.raw, spec.gap), keys: spec.keys })
  }
  body += trailingGap
  return { body, init }
}

function cur(key: string, isEmptyParagraph = false): FidelityCurrentBlock {
  return { key, isEmptyParagraph }
}

function keysOf(list: FidelityInitBlock[]): string[] {
  return list.flatMap((item) => item.keys)
}

function currentFromInit(init: FidelityInitBlock[]): FidelityCurrentBlock[] {
  return keysOf(init).map((key) => cur(key))
}

/** mock serializeOne：editorContent 是「编辑器当前内容」的可变映射，测试直接改写它模拟编辑/undo */
function makeSerializer(editorContent: Map<string, string | null>): (key: string) => string | null {
  return (key) => (editorContent.has(key) ? editorContent.get(key) ?? null : null)
}

function serializerFromInit(init: FidelityInitBlock[], overrides?: Map<string, string | null>): (key: string) => string | null {
  const map = new Map<string, string | null>()
  for (const item of init) {
    for (const key of item.keys) {
      map.set(key, item.ir.rawText)
    }
  }
  if (overrides) {
    for (const [key, value] of overrides) {
      map.set(key, value)
    }
  }
  return makeSerializer(map)
}

/** 标准四段夹具：含文档头部前导空行（首块 gapBefore 内）与尾部空行 */
function standardFixture(): { body: string; init: FidelityInitBlock[]; trailingGap: string } {
  const specs: FakeSpec[] = [
    { kind: 'heading', raw: '# 标题', gap: '\n\n', keys: ['k1'] },
    { kind: 'paragraph', raw: '第一段文字', gap: '\n\n', keys: ['k2'] },
    { kind: 'paragraph', raw: '第二段文字', gap: '\n\n', keys: ['k3'] },
    { kind: 'codeBlock', raw: '```js\nconst a = 1\n```', gap: '\n\n', keys: ['k4'] }
  ]
  const trailingGap = '\n\n\n'
  const { body, init } = buildFixture(specs, trailingGap)
  return { body, init, trailingGap }
}

function assemble(session: FidelitySession, current: FidelityCurrentBlock[], serialize: (key: string) => string | null): string {
  return assembleIncrementalMarkdown(session, current, serialize)
}

// —— envelope 单元测试 ——

describe('envelope: parse/extract/join', () => {
  it('无 frontmatter 无 BOM 的纯文本', () => {
    const env = extractMarkdownEnvelope('hello\nworld\n')
    expect(env.bom).toBe('')
    expect(env.frontmatter).toBeNull()
    expect(env.body).toBe('hello\nworld\n')
    expect(env.eol).toBe('\n')
    expect(env.hadTrailingNewline).toBe(true)
  })

  it('BOM + frontmatter + body 三段边界', () => {
    const raw = '﻿---\ntitle: x\n---\n正文\n'
    const env = extractMarkdownEnvelope(raw)
    expect(env.bom).toBe('﻿')
    expect(env.frontmatter).toBe('---\ntitle: x\n---\n')
    expect(env.body).toBe('正文\n')
    // 完整往返
    expect(joinMarkdownEnvelope(env, env.body)).toBe(raw)
  })

  it('frontmatter 定界行允许尾随空格/制表符', () => {
    const raw = '---  \na: 1\n---\t\nbody\n'
    const env = extractMarkdownEnvelope(raw)
    expect(env.frontmatter).toBe('---  \na: 1\n---\t\n')
    expect(env.body).toBe('body\n')
  })

  it('frontmatter 直接结束于 EOF（无尾换行）', () => {
    const raw = '---\na: 1\n---'
    const env = extractMarkdownEnvelope(raw)
    expect(env.frontmatter).toBe('---\na: 1\n---')
    expect(env.body).toBe('')
    expect(joinMarkdownEnvelope(env, env.body)).toBe(raw)
  })

  it('只有首行 --- 没有闭合 → 不识别为 frontmatter', () => {
    const raw = '---\nnot closed\n'
    const env = extractMarkdownEnvelope(raw)
    expect(env.frontmatter).toBeNull()
    expect(env.body).toBe(raw)
  })

  it('CRLF 主导判定：CRLF 数量 >= LF 判 CRLF', () => {
    expect(detectDominantEol('a\r\nb\r\nc')).toBe('\r\n')
    expect(detectDominantEol('a\r\nb\nc')).toBe('\r\n') // 1 vs 1 → CRLF
    expect(detectDominantEol('a\nb\nc\r\n')).toBe('\n') // LF 更多
    expect(detectDominantEol('no newline')).toBe('\n')
  })

  it('CRLF 文件完整往返', () => {
    const raw = 'line1\r\nline2\r\nline3\r\n'
    const env = extractMarkdownEnvelope(raw)
    expect(env.eol).toBe('\r\n')
    expect(env.hadTrailingNewline).toBe(true)
    expect(joinMarkdownEnvelope(env, env.body)).toBe(raw)
  })

  it('BOM + 无尾换行往返', () => {
    const raw = '﻿no trailing newline'
    const env = extractMarkdownEnvelope(raw)
    expect(env.bom).toBe('﻿')
    expect(env.hadTrailingNewline).toBe(false)
    expect(joinMarkdownEnvelope(env, env.body)).toBe(raw)
  })

  it('join：body 丢失尾换行时按 hadTrailingNewline 补回', () => {
    const env = extractMarkdownEnvelope('abc\n')
    expect(joinMarkdownEnvelope(env, 'abc')).toBe('abc\n')
  })

  it('join：原本无尾换行则不补', () => {
    const env = extractMarkdownEnvelope('abc')
    expect(joinMarkdownEnvelope(env, 'abc')).toBe('abc')
  })

  it('join：body 为空不补尾换行', () => {
    const env = extractMarkdownEnvelope('abc\n')
    expect(joinMarkdownEnvelope(env, '')).toBe('')
  })

  it('join：frontmatter 无尾换行且 body 非空时补 eol', () => {
    // frontmatter 面板写回的 frontmatter 可能不带尾换行
    const env = extractMarkdownEnvelope('---\na: 1\n---\nbody\n')
    env.frontmatter = '---\na: 2\n---'
    expect(joinMarkdownEnvelope(env, 'body\n')).toBe('---\na: 2\n---\nbody\n')
  })

  it('convertEol：CRLF 归一与幂等', () => {
    expect(convertEol('a\nb', '\r\n')).toBe('a\r\nb')
    expect(convertEol('a\r\nb', '\r\n')).toBe('a\r\nb')
    expect(convertEol('a\rb', '\r\n')).toBe('a\r\nb') // 孤立 \r 也归一
    expect(convertEol('a\r\nb', '\n')).toBe('a\nb')
    expect(convertEol('', '\r\n')).toBe('')
  })

  it('parseMarkdownWithFrontmatter：BOM 后紧跟 frontmatter', () => {
    const parsed = parseMarkdownWithFrontmatter('﻿---\nx: 1\n---\nrest')
    expect(parsed.bom).toBe('﻿')
    expect(parsed.frontmatter).toBe('---\nx: 1\n---\n')
    expect(parsed.markdownBody).toBe('rest')
  })
})

// —— fidelity 引擎：初始化校验 ——

describe('fidelity: 初始化', () => {
  it('tiling 不满足时抛错', () => {
    expect(() =>
      createFidelitySession('abc', [{ ir: fakeIr('paragraph', 'xyz', ''), keys: ['k1'] }])
    ).toThrow(/tiling/)
  })

  it('重复 editor key 抛错', () => {
    const { body, init } = buildFixture([
      { kind: 'paragraph', raw: 'a', gap: '', keys: ['k1'] },
      { kind: 'paragraph', raw: 'b', gap: '\n\n', keys: ['k1'] }
    ])
    expect(() => createFidelitySession(body, init)).toThrow(/duplicated/)
  })

  it('trailingGap 不是 body 后缀时抛错', () => {
    const { body, init } = buildFixture([{ kind: 'paragraph', raw: 'a', gap: '', keys: ['k1'] }], '\n')
    expect(() => createFidelitySession(body, init, { trailingGap: 'zzz' })).toThrow()
  })
})

// —— 场景 1：无编辑 assemble → 输出 === 原文逐字节 ——

describe('fidelity: 无编辑零变化（清单 §2.4 步骤 1 逻辑版）', () => {
  it('无任何编辑时 assemble 逐字节等于原 body', () => {
    const { body, init } = standardFixture()
    const session = createFidelitySession(body, init)
    const out = assemble(session, currentFromInit(init), serializerFromInit(init))
    expect(out).toBe(body)
  })

  it('连同 envelope 的完整文件字节级往返', () => {
    const { body, init } = standardFixture()
    const raw = '﻿---\ntitle: t\n---\n' + body
    const env = extractMarkdownEnvelope(raw)
    expect(env.body).toBe(body)
    const session = createFidelitySession(env.body, init, { eol: env.eol })
    const assembled = assemble(session, currentFromInit(init), serializerFromInit(init))
    expect(joinMarkdownEnvelope(env, assembled)).toBe(raw)
  })

  it('空白文档（无任何块）保持原 body', () => {
    const body = '\n\n\n'
    const session = createFidelitySession(body, [])
    expect(assemble(session, [cur('x', true)], () => '')).toBe(body)
    expect(assemble(session, [], () => '')).toBe(body)
  })
})

// —— 场景 2：编辑单块 → diff 只落该块区域 ——

describe('fidelity: 编辑单块（清单 §2.4 步骤 2 逻辑版）', () => {
  it('编辑第二段后其余字节不动，diff 只落在该块区域', () => {
    const { body, init } = standardFixture()
    const session = createFidelitySession(body, init)
    const content = new Map<string, string | null>()
    for (const item of init) for (const key of item.keys) content.set(key, item.ir.rawText)
    const serialize = makeSerializer(content)

    // 编辑 k2：prev baseline 是编辑前导出（== rawText）
    const edited = '第一段改动了'
    session.markDirty('k2', content.get('k2') ?? undefined)
    content.set('k2', edited)

    const out = assemble(session, currentFromInit(init), serialize)
    expect(out).not.toBe(body)

    // 编辑块之前的所有字节（含头部前导空行、第一块与其 gap）逐字节不动
    const block1End = '\n\n# 标题\n\n'.length
    expect(out.slice(0, block1End)).toBe(body.slice(0, block1End))
    // 编辑块之后的所有字节（gap + 第三段 + 代码块 + trailingGap）逐字节不动
    const tailStart = body.indexOf('第二段文字')
    const tail = body.slice(tailStart)
    expect(out.endsWith(tail)).toBe(true)
    // 编辑块区域被替换为新导出
    expect(out).toContain(edited)
    expect(out).not.toContain('第一段文字')
  })

  it('编辑首块时文档头部前导空白仍然保留（D1 语义）', () => {
    const { body, init } = standardFixture()
    const session = createFidelitySession(body, init)
    const content = new Map<string, string | null>()
    for (const item of init) for (const key of item.keys) content.set(key, item.ir.rawText)
    session.markDirty('k1', content.get('k1') ?? undefined)
    content.set('k1', '# 标题改')
    const out = assemble(session, currentFromInit(init), makeSerializer(content))
    expect(out.startsWith('\n\n')).toBe(true)
    expect(out).toContain('# 标题改')
  })
})

// —— 场景 3：CRLF/BOM/尾换行 envelope 维度 ——

describe('fidelity: CRLF 文件（清单 §2.4 步骤 3 逻辑版）', () => {
  it('CRLF 文件编辑单块：透传字节保持 CRLF，新导出块 LF→CRLF 归一', () => {
    const specs: FakeSpec[] = [
      { kind: 'paragraph', raw: '第一段', gap: '', keys: ['k1'] },
      { kind: 'paragraph', raw: '第二段', gap: '\r\n\r\n', keys: ['k2'] }
    ]
    const { body, init } = buildFixture(specs, '\r\n')
    const session = createFidelitySession(body, init)
    expect(session.eol).toBe('\r\n')

    const content = new Map<string, string | null>()
    for (const item of init) for (const key of item.keys) content.set(key, item.ir.rawText)
    session.markDirty('k2', content.get('k2') ?? undefined)
    content.set('k2', '第二段\n多行改动') // 编辑器导出为 LF

    const out = assemble(session, currentFromInit(init), makeSerializer(content))
    expect(out).toBe('第一段\r\n\r\n第二段\r\n多行改动\r\n')
    // 不含任何裸 LF
    expect(out.replace(/\r\n/g, '')).not.toContain('\n')
  })

  it('BOM + 无尾换行文件的完整编辑往返', () => {
    const specs: FakeSpec[] = [
      { kind: 'paragraph', raw: '只有一段', gap: '', keys: ['k1'] }
    ]
    const { body, init } = buildFixture(specs, '')
    const raw = '﻿' + body
    const env = extractMarkdownEnvelope(raw)
    expect(env.hadTrailingNewline).toBe(false)
    const session = createFidelitySession(env.body, init, { eol: env.eol })
    // 无编辑
    const out = assemble(session, currentFromInit(init), serializerFromInit(init))
    expect(joinMarkdownEnvelope(env, out)).toBe(raw)
  })
})

// —— 场景 4：undo → 恢复透传、dirty 清空、输出回原文 ——

describe('fidelity: undo 恢复（清单 §2.4 步骤 5 逻辑版）', () => {
  it('编辑后 undo：导出 === baseline → 恢复透传、dirty 清空、输出逐字节回原文', () => {
    const { body, init } = standardFixture()
    const session = createFidelitySession(body, init)
    const content = new Map<string, string | null>()
    for (const item of init) for (const key of item.keys) content.set(key, item.ir.rawText)
    const serialize = makeSerializer(content)
    const current = currentFromInit(init)

    // 第一次编辑
    session.markDirty('k2', content.get('k2') ?? undefined)
    content.set('k2', '改动1')
    expect(assemble(session, current, serialize)).not.toBe(body)
    expect(session.dirty.has('k2')).toBe(true)

    // 继续编辑（同一块第二次变脏：baseline 不被覆盖）
    session.markDirty('k2', content.get('k2') ?? undefined)
    content.set('k2', '改动2')
    expect(assemble(session, current, serialize)).toContain('改动2')

    // undo 链一路回到原文：diff 层再次 markDirty（prev 为中间态），
    // 但 baseline 仍是首次捕获的原文导出
    session.markDirty('k2', content.get('k2') ?? undefined)
    content.set('k2', '第一段文字') // 内容回到原文导出形态
    const out = assemble(session, current, serialize)
    expect(out).toBe(body)
    expect(session.dirty.size).toBe(0)
  })

  it('undo 后再次编辑：baseline 重新捕获，不会命中陈旧 baseline', () => {
    const { body, init } = standardFixture()
    const session = createFidelitySession(body, init)
    const content = new Map<string, string | null>()
    for (const item of init) for (const key of item.keys) content.set(key, item.ir.rawText)
    const serialize = makeSerializer(content)
    const current = currentFromInit(init)

    // 编辑 → undo 恢复
    session.markDirty('k3', content.get('k3') ?? undefined)
    content.set('k3', '临时改动')
    assemble(session, current, serialize)
    content.set('k3', '第二段文字')
    expect(assemble(session, current, serialize)).toBe(body)
    expect(session.dirty.size).toBe(0)

    // 再次编辑同一块
    session.markDirty('k3', content.get('k3') ?? undefined)
    content.set('k3', '新改动')
    const out = assemble(session, current, serialize)
    expect(out).toContain('新改动')
    expect(out).not.toBe(body)
  })
})

// —— 场景 5：重排/插入/删除 ——

describe('fidelity: 结构变化（清单 §2.1 规则 5 拖拽保原文）', () => {
  it('交换两个块：未编辑块逐字节透传，gapBefore 随块移动', () => {
    const { body, init } = standardFixture()
    const session = createFidelitySession(body, init)
    // 干净块绝不调用 serializeOne：任何序列化调用都算测试失败
    const serialize = (): string | null => {
      throw new Error('clean blocks must not be re-serialized')
    }
    // k2/k3 交换位置（无编辑，无 dirty）
    const reordered = [cur('k1'), cur('k3'), cur('k2'), cur('k4')]
    const out = assemble(session, reordered, serialize)
    // 块 rawText 按新顺序原样透传，各自携带原 gap（此处两者 gap 同构均为 \n\n）
    expect(out).toBe('\n\n# 标题\n\n第二段文字\n\n第一段文字\n\n```js\nconst a = 1\n```\n\n\n')
    // 与原文的差异仅在于两块顺序，字节总数不变
    expect(out.length).toBe(body.length)
  })

  it('不同 gap 的块重排：gap 跟随块走', () => {
    const specs: FakeSpec[] = [
      { kind: 'paragraph', raw: 'AAA', gap: '', keys: ['k1'] },
      { kind: 'paragraph', raw: 'BBB', gap: '\n\n\n\n', keys: ['k2'] }, // 三个空行
      { kind: 'paragraph', raw: 'CCC', gap: '\n\n', keys: ['k3'] }
    ]
    const { body, init } = buildFixture(specs, '\n')
    expect(body).toBe('AAA\n\n\n\nBBB\n\nCCC\n')
    const session = createFidelitySession(body, init)
    const serialize = serializerFromInit(init)
    // BBB 与 CCC 交换
    const out = assemble(session, [cur('k1'), cur('k3'), cur('k2')], serialize)
    expect(out).toBe('AAA\n\nCCC\n\n\n\nBBB\n')
  })

  it('中间插入新块：新块前后按规则补空行，后续块保留原 gap', () => {
    const specs: FakeSpec[] = [
      { kind: 'paragraph', raw: 'AAA', gap: '', keys: ['k1'] },
      { kind: 'paragraph', raw: 'BBB', gap: '\n\n', keys: ['k2'] }
    ]
    const { body, init } = buildFixture(specs, '\n')
    const session = createFidelitySession(body, init)
    const content = new Map<string, string | null>()
    for (const item of init) for (const key of item.keys) content.set(key, item.ir.rawText)
    content.set('kNew', '新插入')
    // 新块插到 k1 k2 之间
    const out = assemble(session, [cur('k1'), cur('kNew'), cur('k2')], makeSerializer(content))
    // k1 raw + fallback(eol+eol) + 新插入 + k2 原 gap(\n\n) + BBB + trailing
    expect(out).toBe('AAA\n\n新插入\n\nBBB\n')
  })

  it('插入空段落：空段落前只补单个 eol，后续块保留原 gap', () => {
    const specs: FakeSpec[] = [
      { kind: 'paragraph', raw: 'AAA', gap: '', keys: ['k1'] },
      { kind: 'paragraph', raw: 'BBB', gap: '\n\n', keys: ['k2'] }
    ]
    const { body, init } = buildFixture(specs, '\n')
    const session = createFidelitySession(body, init)
    const content = new Map<string, string | null>()
    for (const item of init) for (const key of item.keys) content.set(key, item.ir.rawText)
    content.set('kEmpty', '') // 空段落导出为空串
    const out = assemble(session, [cur('k1'), cur('kEmpty', true), cur('k2')], makeSerializer(content))
    // AAA + eol + '' + k2 原 gap(\n\n) + BBB + trailing
    expect(out).toBe('AAA\n\n\nBBB\n')
  })

  it('删除中间块：剩余块字节不动，各自保留原 gap', () => {
    const specs: FakeSpec[] = [
      { kind: 'paragraph', raw: 'AAA', gap: '', keys: ['k1'] },
      { kind: 'paragraph', raw: 'BBB', gap: '\n\n', keys: ['k2'] },
      { kind: 'paragraph', raw: 'CCC', gap: '\n\n\n', keys: ['k3'] }
    ]
    const { body, init } = buildFixture(specs, '\n')
    const session = createFidelitySession(body, init)
    const out = assemble(session, [cur('k1'), cur('k3')], serializerFromInit(init))
    expect(out).toBe('AAA\n\n\nCCC\n')
  })

  it('删光全文为单个空段落 → 输出空 body', () => {
    const { body, init } = standardFixture()
    const session = createFidelitySession(body, init)
    // 用户删光后只剩一个新的空段落块
    session.markDirty('kNewEmpty', '')
    const out = assemble(session, [cur('kNewEmpty', true)], () => '')
    expect(out).toBe('')
  })
})

// —— 场景 6：composite group ——

describe('fidelity: composite group（多段引用拆块防御网）', () => {
  function groupFixture(): { body: string; init: FidelityInitBlock[] } {
    // 一个多段引用原始块被拆成两个相邻编辑器块 q1/q2
    const specs: FakeSpec[] = [
      { kind: 'paragraph', raw: '前文', gap: '', keys: ['k0'] },
      { kind: 'quote', raw: '> 第一段\n>\n> 第二段', gap: '\n\n', keys: ['q1', 'q2'] },
      { kind: 'paragraph', raw: '后文', gap: '\n\n', keys: ['k9'] }
    ]
    return buildFixture(specs, '\n')
  }

  function groupSerializer(groupExport: { q1: string; q2: string }): (key: string) => string | null {
    const content = new Map<string, string | null>()
    content.set('k0', '前文')
    content.set('k9', '后文')
    content.set('q1', groupExport.q1)
    content.set('q2', groupExport.q2)
    return makeSerializer(content)
  }

  it('组完整且无编辑 → 整组透传 rawSlice，逐字节等于原文', () => {
    const { body, init } = groupFixture()
    const session = createFidelitySession(body, init)
    const serialize = groupSerializer({ q1: '> 第一段\n>', q2: '> 第二段' })
    const out = assemble(session, currentFromInit(init), serialize)
    expect(out).toBe(body)
  })

  it('组内 undo（导出 === baseline）→ 整组透传恢复，dirty 清空', () => {
    const { body, init } = groupFixture()
    const session = createFidelitySession(body, init)
    const q1Baseline = '> 第一段\n>'
    const serialize = groupSerializer({ q1: q1Baseline, q2: '> 第二段' })
    // q1 被标脏但导出与 baseline 一致（undo 回原）
    session.markDirty('q1', q1Baseline)
    const out = assemble(session, currentFromInit(init), serialize)
    expect(out).toBe(body)
    expect(session.dirty.size).toBe(0)
  })

  it('组内真编辑 → 拆组逐块导出，rawSlice 不再透传', () => {
    const { body, init } = groupFixture()
    const session = createFidelitySession(body, init)
    const q1Baseline = '> 第一段\n>'
    const editedQ1 = '> 第一段改动\n>'
    const serialize = groupSerializer({ q1: editedQ1, q2: '> 第二段' })
    session.markDirty('q1', q1Baseline)
    const out = assemble(session, currentFromInit(init), serialize)
    expect(out).not.toBe(body)
    // 组 rawSlice 的原始形态（含单独一行 '>'）不再整体出现
    expect(out).not.toContain('> 第一段\n>\n> 第二段')
    // 两个成员各自导出
    expect(out).toContain(editedQ1)
    expect(out).toContain('> 第二段')
    // 前后文块字节不动
    expect(out.startsWith('前文\n\n')).toBe(true)
    expect(out.endsWith('后文\n')).toBe(true)
  })

  it('成员被移出原位 → 组破坏逐块导出', () => {
    const { body, init } = groupFixture()
    const session = createFidelitySession(body, init)
    const serialize = groupSerializer({ q1: '> 第一段\n>', q2: '> 第二段' })
    // q2 被拖到 k9 之后
    const reordered = [cur('k0'), cur('q1'), cur('k9'), cur('q2')]
    const out = assemble(session, reordered, serialize)
    expect(out).not.toContain('> 第一段\n>\n> 第二段')
  })

  it('删除组成员后 undo 恢复 → 组重新完整透传（D2：不永久锁定）', () => {
    const { body, init } = groupFixture()
    const session = createFidelitySession(body, init)
    const serialize = groupSerializer({ q1: '> 第一段\n>', q2: '> 第二段' })
    // 删除 q2（无 dirty：结构变化本身不标脏）
    const afterDelete = assemble(session, [cur('k0'), cur('q1'), cur('k9')], serialize)
    expect(afterDelete).not.toBe(body)
    // undo 删除：q2 回到原位且 diff 层把它标脏，但导出 === baseline
    session.markDirty('q2', '> 第二段')
    const restored = assemble(session, currentFromInit(init), serialize)
    expect(restored).toBe(body)
    expect(session.dirty.size).toBe(0)
  })

  it('整组拖拽移动位置：成员顺序不变 → 仍整组透传', () => {
    const { body, init } = groupFixture()
    const session = createFidelitySession(body, init)
    const serialize = groupSerializer({ q1: '> 第一段\n>', q2: '> 第二段' })
    // 整组移动到文末（q1 q2 相邻且顺序不变）
    const reordered = [cur('k0'), cur('k9'), cur('q1'), cur('q2')]
    const out = assemble(session, reordered, serialize)
    // 组的 rawSlice 原样出现（含组间换行的原文形态）
    expect(out).toContain('> 第一段\n>\n> 第二段')
  })
})

// —— 场景 7：frontmatter 仅 fm 变化 body 字节不动 ——

describe('fidelity: frontmatter 通道（清单 §2.1 规则 6）', () => {
  it('仅 frontmatter 变化时 body 字节不动', () => {
    const { body, init } = standardFixture()
    const raw = '---\ntitle: old\n---\n' + body
    const env = extractMarkdownEnvelope(raw)
    const session = createFidelitySession(env.body, init, { eol: env.eol })
    const assembled = assemble(session, currentFromInit(init), serializerFromInit(init))
    expect(assembled).toBe(body)
    // frontmatter 面板修改只改 envelope
    env.frontmatter = '---\ntitle: new\n---\n'
    const joined = joinMarkdownEnvelope(env, assembled)
    expect(joined).toBe('---\ntitle: new\n---\n' + body)
    // body 区域逐字节不动
    expect(joined.endsWith(body)).toBe(true)
  })
})

// —— invalidateBaselines 语义 ——

describe('fidelity: invalidateBaselines 兜底', () => {
  it('调用后所有绑定块标 dirty、baseline 清空，undo 不再恢复透传', () => {
    const { body, init } = standardFixture()
    const session = createFidelitySession(body, init)
    const content = new Map<string, string | null>()
    for (const item of init) for (const key of item.keys) content.set(key, item.ir.rawText)
    const serialize = makeSerializer(content)
    const current = currentFromInit(init)

    session.markDirty('k2', content.get('k2') ?? undefined)
    content.set('k2', '改动')
    assemble(session, current, serialize)

    session.invalidateBaselines()
    expect(session.dirty.size).toBeGreaterThan(0)

    // 即使内容回到原文导出形态，也不会恢复透传（保守兜底：内容正确优先）
    content.set('k2', '第一段文字')
    const out = assemble(session, current, serialize)
    expect(session.dirty.size).toBeGreaterThan(0)
    expect(out).toContain('第一段文字')
  })
})
