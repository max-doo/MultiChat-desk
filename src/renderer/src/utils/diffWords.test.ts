/**
 * diffWords 纯逻辑实证：
 * CJK 措辞修改（最重要样本）、跨行改写、空白标点边界、mergePairs 阅读序、
 * shift 边界右移收敛、分组并合阈值、token/编辑步熔断降级、双侧重构不变量。
 */
import { describe, it, expect } from 'vitest'
import { diffWords, tokenizeWords, MAX_WORD_TOKENS } from './diffWords'

/** 双侧重构不变量：忽略 ins 部件拼接应还原 base 文本，忽略 del 部件拼接应还原 curr 文本 */
function expectRoundTrip(base: string, curr: string): void {
  const r = diffWords(base, curr)
  expect(r.degraded).toBe(false)
  const baseRebuild = r.groups.flatMap(g => g.parts).filter(p => p.kind !== 'ins').map(p => p.text).join('')
  const currRebuild = r.groups.flatMap(g => g.parts).filter(p => p.kind !== 'del').map(p => p.text).join('')
  expect(baseRebuild).toBe(base)
  expect(currRebuild).toBe(curr)
}

describe('tokenizeWords token 化规则', () => {
  it('CJK 逐字、拉丁字母数字连续成词、空白连续、标点独立', () => {
    expect(tokenizeWords('他去了北京 abc123  test,。')).toEqual([
      '他', '去', '了', '北', '京', ' ', 'abc123', '  ', 'test', ',', '。'
    ])
  })

  it('数字与字母混排成同一词 token', () => {
    expect(tokenizeWords('v2.5版')).toEqual(['v2', '.', '5', '版'])
  })

  it('换行并入空白 token', () => {
    expect(tokenizeWords('a\n\nb')).toEqual(['a', '\n\n', 'b'])
  })
})

describe('diffWords 中文措辞修改（核心样本）', () => {
  it('"他去了北京"→"他回了上海"：两处单字替换，小间隔并入同一高亮组', () => {
    const r = diffWords('他去了北京', '他回了上海')
    expect(r.degraded).toBe(false)
    expect(r.groups.map(g => g.kind)).toEqual(['keep', 'change'])
    const change = r.groups[1]
    // 阅读序：del 部件在前、配对 ins 部件紧跟；中间 1 个保留 token（了）桥接两处替换
    expect(change.parts.map(p => `${p.kind}:${p.text}`)).toEqual([
      'del:去', 'ins:回', 'keep:了', 'del:北京', 'ins:上海'
    ])
    expectRoundTrip('他去了北京', '他回了上海')
  })

  it('跨行改写：变更跨越换行符时换行留在 keep 组', () => {
    const base = '第一段写着春天来了。\n第二段没有变化。'
    const curr = '第一段写着夏天到了。\n第二段没有变化。'
    const r = diffWords(base, curr)
    expect(r.degraded).toBe(false)
    expect(r.groups.map(g => g.kind)).toEqual(['keep', 'change', 'keep'])
    expect(r.groups[2].parts[0].text).toContain('\n')
    expectRoundTrip(base, curr)
  })
})

describe('diffWords 空白与标点边界', () => {
  it('空白宽度变化与标点替换各自成替换对', () => {
    const r = diffWords('hello world, foo!', 'hello  world. foo!')
    expect(r.degraded).toBe(false)
    const texts = r.groups.flatMap(g => g.parts).map(p => `${p.kind}:${JSON.stringify(p.text)}`)
    expect(texts).toEqual([
      'keep:"hello"',
      'del:" "', 'ins:"  "',
      'keep:"world"',
      'del:","', 'ins:"."',
      'keep:" foo!"'
    ])
    expectRoundTrip('hello world, foo!', 'hello  world. foo!')
  })

  it('拉丁词替换 + 词尾插入', () => {
    const r = diffWords('the quick brown fox', 'the quick red fox jumps')
    expect(r.degraded).toBe(false)
    const change = r.groups.find(g => g.kind === 'change')
    expect(change?.parts.map(p => `${p.kind}:${p.text}`)).toEqual([
      'del:brown', 'ins:red', 'keep: fox', 'ins: jumps'
    ])
    expectRoundTrip('the quick brown fox', 'the quick red fox jumps')
  })
})

describe('diffWords mergePairs 阅读序', () => {
  it('替换对内强制 del 部件在前、ins 部件紧跟（旧词删除线紧跟新词）', () => {
    const r = diffWords('措辞甲和措辞乙', '措辞丙和措辞丁')
    expect(r.degraded).toBe(false)
    const parts = r.groups.flatMap(g => g.parts)
    for (let i = 0; i < parts.length - 1; i++) {
      if (parts[i].kind === 'ins') {
        // ins 部件要么紧跟配对 del 部件（阅读序），要么紧跟组内桥接 keep
        expect(['del', 'keep']).toContain(parts[i - 1].kind)
      }
    }
    expect(parts.some(p => p.kind === 'del' && p.text === '甲')).toBe(true)
    expect(parts.some(p => p.kind === 'ins' && p.text === '丙')).toBe(true)
    expectRoundTrip('措辞甲和措辞乙', '措辞丙和措辞丁')
  })
})

describe('diffWords shift 边界右移（重复字串碎片收敛）', () => {
  it('"了了了"→"了了了了"：插入收敛到末尾，keep 组在前', () => {
    const r = diffWords('了了了', '了了了了')
    expect(r.degraded).toBe(false)
    expect(r.groups.map(g => g.kind)).toEqual(['keep', 'change'])
    expect(r.groups[0].parts[0].text).toBe('了了了')
    const insGroup = r.groups[1]
    expect(insGroup.parts).toHaveLength(1)
    expect(insGroup.parts[0].kind).toBe('ins')
    expect(insGroup.parts[0].text).toBe('了')
    expectRoundTrip('了了了', '了了了了')
  })
})

describe('diffWords 展示分组合并阈值', () => {
  it('间隔 2 个保留 token 的两处变更并入同一组', () => {
    // 两处 去→回 替换之间隔着 京/和 两个保留 token（< 3）→ 同组，桥接保留留在组内
    const r = diffWords('他去京和去了沪尾', '他回京和回了沪尾')
    expect(r.degraded).toBe(false)
    expect(r.groups.map(g => g.kind)).toEqual(['keep', 'change', 'keep'])
    const change = r.groups[1]
    expect(change.parts.map(p => p.kind)).toEqual(['del', 'ins', 'keep', 'del', 'ins'])
    expectRoundTrip('他去京和去了沪尾', '他回京和回了沪尾')
  })

  it('间隔 3 个及以上保留 token 的两处变更拆分为两组', () => {
    // 北京和 = 3 个保留 token → 不合并
    const r = diffWords('他去北京和去了上海两地', '他回北京和回了上海两地')
    expect(r.degraded).toBe(false)
    expect(r.groups.map(g => g.kind)).toEqual(['keep', 'change', 'keep', 'change', 'keep'])
    expectRoundTrip('他去北京和去了上海两地', '他回北京和回了上海两地')
  })
})

describe('diffWords 熔断降级', () => {
  it('单侧 token 数超过 MAX_WORD_TOKENS → degraded，groups 为空', () => {
    const base = '字'.repeat(MAX_WORD_TOKENS + 1)
    const r = diffWords(base, base + '尾')
    expect(r.degraded).toBe(true)
    expect(r.groups).toEqual([])
    expect(r.baseTokenCount).toBe(MAX_WORD_TOKENS + 1)
  })

  it('编辑步超过 800（全无共同 token 的成对文本）→ degraded', () => {
    const base = Array.from({ length: 500 }, (_, i) => `a${i}`).join(' ')
    const curr = Array.from({ length: 500 }, (_, i) => `b${i}`).join(' ')
    const r = diffWords(base, curr)
    expect(r.degraded).toBe(true)
    expect(r.groups).toEqual([])
  })

  it('degraded 语义不是"无差异"——文本确实有差异时同样降级', () => {
    const base = '字'.repeat(MAX_WORD_TOKENS + 1)
    const curr = '字'.repeat(MAX_WORD_TOKENS + 1) + '改'
    const r = diffWords(base, curr)
    expect(r.degraded).toBe(true)
  })
})

describe('diffWords 边界输入', () => {
  it('双侧空文本 → 空 groups', () => {
    const r = diffWords('', '')
    expect(r.degraded).toBe(false)
    expect(r.groups).toEqual([])
  })

  it('完全相同文本 → 单 keep 组', () => {
    const r = diffWords('完全相同', '完全相同')
    expect(r.degraded).toBe(false)
    expect(r.groups).toHaveLength(1)
    expect(r.groups[0].kind).toBe('keep')
  })

  it('空 → 内容：单 change 组仅含 ins 部件，base 区间为空', () => {
    const r = diffWords('', '新增内容')
    expect(r.degraded).toBe(false)
    expect(r.groups).toHaveLength(1)
    expect(r.groups[0].parts.every(p => p.kind === 'ins')).toBe(true)
    expect(r.groups[0].baseEnd - r.groups[0].baseStart).toBe(0)
    expectRoundTrip('', '新增内容')
  })

  it('内容 → 空：单 change 组仅含 del 部件，curr 区间为空', () => {
    const r = diffWords('删除内容', '')
    expect(r.degraded).toBe(false)
    expect(r.groups).toHaveLength(1)
    expect(r.groups[0].parts.every(p => p.kind === 'del')).toBe(true)
    expect(r.groups[0].currEnd - r.groups[0].currStart).toBe(0)
    expectRoundTrip('删除内容', '')
  })
})

describe('diffWords 部件字符区间', () => {
  it('区间随文本偏移推进且插入部件 base 区间零宽', () => {
    const r = diffWords('他去了北京', '他回了上海')
    const parts = r.groups.flatMap(g => g.parts)
    const firstIns = parts.find(p => p.kind === 'ins')
    expect(firstIns).toBeDefined()
    expect((firstIns?.baseEnd ?? 0) - (firstIns?.baseStart ?? 0)).toBe(0)
    const firstDel = parts.find(p => p.kind === 'del')
    expect(firstDel).toBeDefined()
    expect((firstDel?.currEnd ?? 0) - (firstDel?.currStart ?? 0)).toBe(0)
    // 用区间切片还原部件文本
    if (firstDel) {
      expect('他去了北京'.slice(firstDel.baseStart, firstDel.baseEnd)).toBe(firstDel.text)
    }
    if (firstIns) {
      expect('他回了上海'.slice(firstIns.currStart, firstIns.currEnd)).toBe(firstIns.text)
    }
  })
})
