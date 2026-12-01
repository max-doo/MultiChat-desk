/**
 * diffLinesStructured 纯逻辑实证：
 * keep/insert/delete/modify 四型的双侧区间与原文、CRLF 归一化、空文件/末尾换行边界、
 * 熔断样本、assembleHunks 合并规则与 kind 推导、worker 序列化助手。
 */
import { describe, it, expect } from 'vitest'
import { assembleHunks, diffLinesStructured, runWorkerSideStructuredDiff } from './diffLinesStructured'
import { MAX_DIFF_STEPS } from './diffCore'

describe('diffLinesStructured 基本分段', () => {
  it('完全相同文本 → 单条 keep op 携带双侧原文', () => {
    const r = diffLinesStructured('a\nb\nc', 'a\nb\nc')
    expect(r.truncated).toBe(false)
    expect(r.ops).toEqual([
      {
        type: 'keep',
        baseStart: 0,
        baseEnd: 3,
        currStart: 0,
        currEnd: 3,
        baseLines: ['a', 'b', 'c'],
        currLines: ['a', 'b', 'c']
      }
    ])
  })

  it('单行修改 → keep/modify/keep，modify 双侧各一行且携带原文', () => {
    const r = diffLinesStructured('他去了北京\n第二天回来\n', '他回了上海\n第二天回来\n')
    expect(r.truncated).toBe(false)
    expect(r.ops.map(op => op.type)).toEqual(['modify', 'keep'])
    const modify = r.ops[0]
    expect([modify.baseStart, modify.baseEnd, modify.currStart, modify.currEnd]).toEqual([0, 1, 0, 1])
    expect(modify.baseLines).toEqual(['他去了北京'])
    expect(modify.currLines).toEqual(['他回了上海'])
  })

  it('纯插入 op：base 侧为空区间（baseStart === baseEnd），curr 侧携带新行原文', () => {
    const r = diffLinesStructured('a\nb\nc\n', 'a\nx\ny\nb\nc\n')
    expect(r.truncated).toBe(false)
    const insert = r.ops.find(op => op.type === 'insert')
    expect(insert).toBeDefined()
    expect([insert?.baseStart, insert?.baseEnd]).toEqual([1, 1])
    expect([insert?.currStart, insert?.currEnd]).toEqual([1, 3])
    expect(insert?.baseLines).toEqual([])
    expect(insert?.currLines).toEqual(['x', 'y'])
  })

  it('纯删除 op：curr 侧为空区间（currStart === currEnd），base 侧携带被删行原文', () => {
    const r = diffLinesStructured('a\nx\ny\nb\nc\n', 'a\nb\nc\n')
    expect(r.truncated).toBe(false)
    const del = r.ops.find(op => op.type === 'delete')
    expect(del).toBeDefined()
    expect([del?.baseStart, del?.baseEnd]).toEqual([1, 3])
    expect([del?.currStart, del?.currEnd]).toEqual([1, 1])
    expect(del?.baseLines).toEqual(['x', 'y'])
    expect(del?.currLines).toEqual([])
  })

  it('修改伴随行数变化 → 单个 modify op 覆盖双侧不等长区间', () => {
    const r = diffLinesStructured('a\nOLD\nz', 'a\nNEW1\nNEW2\nNEW3\nz')
    expect(r.truncated).toBe(false)
    const modify = r.ops.find(op => op.type === 'modify')
    expect(modify).toBeDefined()
    expect([modify?.baseStart, modify?.baseEnd]).toEqual([1, 2])
    expect([modify?.currStart, modify?.currEnd]).toEqual([1, 4])
    expect(modify?.baseLines).toEqual(['OLD'])
    expect(modify?.currLines).toEqual(['NEW1', 'NEW2', 'NEW3'])
  })

  it('keep 段合并为单条紧凑 op（长未变更区间不分拆）', () => {
    const text = Array.from({ length: 50 }, (_, i) => `line-${i}`).join('\n')
    const edited = text.replace('line-25', 'line-25-edited')
    const r = diffLinesStructured(text, edited)
    expect(r.ops.map(op => op.type)).toEqual(['keep', 'modify', 'keep'])
    expect(r.ops[0].baseEnd - r.ops[0].baseStart).toBe(25)
    expect(r.ops[2].baseEnd - r.ops[2].baseStart).toBe(24)
  })
})

describe('diffLinesStructured 归一化与边界', () => {
  it('CRLF 输入归一化后与 LF 输入产出相同 op', () => {
    const lf = diffLinesStructured('a\nb\nc\n', 'a\nB\nc\n')
    const crlf = diffLinesStructured('a\r\nb\r\nc\r\n', 'a\nB\nc\n')
    expect(crlf.truncated).toBe(false)
    expect(crlf.ops).toEqual(lf.ops)
  })

  it('CRLF 与 LF 纯换行差异 → 无差异（全 keep）', () => {
    const r = diffLinesStructured('a\r\nb\r\nc\r\n', 'a\nb\nc\n')
    expect(r.truncated).toBe(false)
    expect(r.ops).toHaveLength(1)
    expect(r.ops[0].type).toBe('keep')
  })

  it('末尾换行不视为新增/删除行', () => {
    const r = diffLinesStructured('abc', 'abc\n')
    expect(r.truncated).toBe(false)
    expect(r.ops).toHaveLength(1)
    expect(r.ops[0].type).toBe('keep')
  })

  it('空文件 → 空操作序列', () => {
    const r = diffLinesStructured('', '')
    expect(r.truncated).toBe(false)
    expect(r.ops).toEqual([])
  })

  it('空文件 → 内容：单条 insert op', () => {
    const r = diffLinesStructured('', 'a\nb\n')
    expect(r.truncated).toBe(false)
    expect(r.ops).toHaveLength(1)
    expect(r.ops[0].type).toBe('insert')
    expect(r.ops[0].currLines).toEqual(['a', 'b'])
  })

  it('内容 → 空文件：单条 delete op 携带全部被删原文', () => {
    const r = diffLinesStructured('a\nb\nc', '')
    expect(r.truncated).toBe(false)
    expect(r.ops).toHaveLength(1)
    expect(r.ops[0].type).toBe('delete')
    expect(r.ops[0].baseLines).toEqual(['a', 'b', 'c'])
  })
})

describe('diffLinesStructured 熔断', () => {
  it('超长单行（压缩 JS/JSON）→ truncated', () => {
    const r = diffLinesStructured('x'.repeat(10_001), 'short')
    expect(r.truncated).toBe(true)
    expect(r.ops).toEqual([])
  })

  it('编辑距离超过 MAX_DIFF_STEPS（全无共同行的成对文本）→ truncated', () => {
    const count = 3_000
    const base = Array.from({ length: count }, (_, i) => `base-${i}`).join('\n')
    const curr = Array.from({ length: count }, (_, i) => `curr-${i}`).join('\n')
    const r = diffLinesStructured(base, curr)
    expect(count + count).toBeGreaterThan(MAX_DIFF_STEPS)
    expect(r.truncated).toBe(true)
    expect(r.ops).toEqual([])
  })

  it('文本超过 1 MiB → truncated', () => {
    const big = 'x'.repeat(1024 * 1024 + 1)
    const r = diffLinesStructured(big, 'short')
    expect(r.truncated).toBe(true)
  })
})

describe('assembleHunks 合并规则', () => {
  it('间隔 1 行保留行的两个变更并入同一 hunk，保留行并入覆盖区间', () => {
    const r = diffLinesStructured('a\nX1\nb\nX2\nc', 'a\nY1\nb\nY2\nc')
    const hunks = assembleHunks(r.ops, 'body')
    expect(hunks).toHaveLength(1)
    const hunk = hunks[0]
    expect(hunk.kind).toBe('modify')
    expect([hunk.baseStart, hunk.baseEnd]).toEqual([1, 4])
    expect([hunk.currStart, hunk.currEnd]).toEqual([1, 4])
    expect(hunk.baseLines).toEqual(['X1', 'b', 'X2'])
    expect(hunk.currLines).toEqual(['Y1', 'b', 'Y2'])
    expect(hunk.section).toBe('body')
    expect(hunk.id).toBe('modify:1:4:1:4')
  })

  it('间隔 2 行保留行的两个变更不合并', () => {
    const r = diffLinesStructured('a\nX1\nb1\nb2\nX2\nc', 'a\nY1\nb1\nb2\nY2\nc')
    const hunks = assembleHunks(r.ops, 'body')
    expect(hunks).toHaveLength(2)
    expect(hunks[0].baseLines).toEqual(['X1'])
    expect(hunks[1].baseLines).toEqual(['X2'])
  })

  it('纯插入 hunk：kind=insert、base 区间为空', () => {
    const r = diffLinesStructured('a\nb', 'a\nb\nc\nd\n')
    const hunks = assembleHunks(r.ops, 'body')
    expect(hunks).toHaveLength(1)
    expect(hunks[0].kind).toBe('insert')
    expect(hunks[0].baseLines).toEqual([])
    expect(hunks[0].currLines).toEqual(['c', 'd'])
    expect(hunks[0].id).toBe('insert:2:4:2:2')
  })

  it('纯删除 hunk：kind=delete、curr 区间为空', () => {
    const r = diffLinesStructured('a\nx\ny\nb', 'a\nb')
    const hunks = assembleHunks(r.ops, 'body')
    expect(hunks).toHaveLength(1)
    expect(hunks[0].kind).toBe('delete')
    expect(hunks[0].baseLines).toEqual(['x', 'y'])
    expect(hunks[0].currLines).toEqual([])
    expect(hunks[0].id).toBe('delete:1:1:1:3')
  })

  it('纯插入被保留行桥接合并后归为 modify（契约口径：双侧均有内容的变更段）', () => {
    const r = diffLinesStructured('a\nb\nc', 'a\nN1\nb\nN2\nc')
    const hunks = assembleHunks(r.ops, 'body')
    expect(hunks).toHaveLength(1)
    expect(hunks[0].kind).toBe('modify')
    expect(hunks[0].baseLines).toEqual(['b'])
    expect(hunks[0].currLines).toEqual(['N1', 'b', 'N2'])
  })

  it('section 参数写入产出', () => {
    const r = diffLinesStructured('key: a', 'key: b')
    const hunks = assembleHunks(r.ops, 'frontmatter')
    expect(hunks).toHaveLength(1)
    expect(hunks[0].section).toBe('frontmatter')
  })

  it('跨空行的两个修改段不合并——空行是块边界代理标志，不参与桥接', () => {
    const r = diffLinesStructured('段落A\n\n段落B', '段落A改\n\n段落B改')
    const hunks = assembleHunks(r.ops, 'body')
    expect(hunks).toHaveLength(2)
    expect(hunks[0].baseLines).toEqual(['段落A'])
    expect(hunks[0].currLines).toEqual(['段落A改'])
    expect(hunks[1].baseLines).toEqual(['段落B'])
    expect(hunks[1].currLines).toEqual(['段落B改'])
  })

  it('跨空行的"修改 + 追加新段落"不合并（端到端验收实证场景）', () => {
    // 修改段与插入段之间恰好间隔 1 行空行（keep）——旧规则桥接合并为单个跨块 hunk，
    // 收紧后空行不参与桥接，两个块级变更各自独立成 hunk
    const r = diffLinesStructured('A\n\nB', 'A改\n\nX\nB')
    const hunks = assembleHunks(r.ops, 'body')
    expect(hunks).toHaveLength(2)
    expect(hunks[0].kind).toBe('modify')
    expect(hunks[0].baseLines).toEqual(['A'])
    expect(hunks[0].currLines).toEqual(['A改'])
    expect(hunks[1].kind).toBe('insert')
    expect(hunks[1].baseLines).toEqual([])
    expect(hunks[1].currLines).toEqual(['X'])
  })

  it('纯空白行（空格/制表符）同样不参与桥接', () => {
    const r = diffLinesStructured('段落A\n   \n段落B', '段落A改\n   \n段落B改')
    const hunks = assembleHunks(r.ops, 'body')
    expect(hunks).toHaveLength(2)
  })

  it('非空保留行间隔的同块措辞修改仍合并（桥接规则不变部分）', () => {
    // 列表项内两行文本等无空行间隔的同块内容：间隔 1 行非空保留行 → 单 hunk
    const r = diffLinesStructured('a\nX1\n同块行\nX2\nc', 'a\nY1\n同块行\nY2\nc')
    const hunks = assembleHunks(r.ops, 'body')
    expect(hunks).toHaveLength(1)
    expect(hunks[0].baseLines).toEqual(['X1', '同块行', 'X2'])
    expect(hunks[0].currLines).toEqual(['Y1', '同块行', 'Y2'])
  })

  it('空行位于变更段内部（无保留行间隔）行为不变——op 内跨块不可拆分', () => {
    // 追加新段落时空行被消费进同一个 modify/insert op 区间内部，
    // 桥接规则不介入，仍为单个 hunk（跨块 hunk 的残余合法路径，投影层降级兜底）
    const r = diffLinesStructured('段A内容', '段A内容修改\n\n新段落')
    const hunks = assembleHunks(r.ops, 'body')
    expect(hunks).toHaveLength(1)
    expect(hunks[0].kind).toBe('modify')
    expect(hunks[0].currLines).toEqual(['段A内容修改', '', '新段落'])
  })

  it('空 ops / 全 keep → 无 hunk', () => {
    expect(assembleHunks([], 'body')).toEqual([])
    const r = diffLinesStructured('same', 'same')
    expect(assembleHunks(r.ops, 'body')).toEqual([])
  })
})

describe('runWorkerSideStructuredDiff 序列化助手', () => {
  it('回显 seq，ops 为可 JSON 序列化的纯对象', () => {
    const response = runWorkerSideStructuredDiff({ seq: 42, baseText: 'a\nb', currText: 'a\nB' })
    expect(response.seq).toBe(42)
    expect(response.truncated).toBe(false)
    expect(() => JSON.stringify(response.ops)).not.toThrow()
    const roundTrip = JSON.parse(JSON.stringify(response.ops))
    expect(roundTrip).toEqual(response.ops)
  })
})
