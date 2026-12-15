import { describe, expect, it, vi } from 'vitest'
import { AgentWriteCoordinator, bashWrites, powerShellWrites } from './agentWriteCoordinator'

function deferred() {
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  return { finish, pending }
}

const noop = (): void => undefined

describe('Agent 文件写入调度', () => {
  it('同一文件互斥，其他文件和不确定目标的 Shell 不等待', async () => {
    const queue = new AgentWriteCoordinator()
    const gate = deferred()
    const owner = queue.run('a', ['one'], undefined, noop, () => gate.pending)
    const events: boolean[] = []
    const waiter = queue.run('b', ['one'], undefined, waiting => events.push(waiting), async () => 2)
    expect(await queue.run('b', ['two'], undefined, noop, async () => 1)).toBe(1)
    expect(await queue.run('c', [], undefined, noop, async () => 3)).toBe(3)
    expect(events).toEqual([true])
    gate.finish()
    await owner
    expect(await waiter).toBe(2)
    expect(events).toEqual([true, false])
  })

  it('超时后不执行，不占用后续写入的资源', async () => {
    vi.useFakeTimers()
    try {
      const queue = new AgentWriteCoordinator()
      const gate = deferred()
      const owner = queue.run('a', ['one'], undefined, noop, () => gate.pending)
      const execute = vi.fn(async () => 2)
      const waiting = vi.fn()
      const failed = expect(queue.run('b', ['one'], undefined, waiting, execute)).rejects.toThrow('超时')
      await vi.advanceTimersByTimeAsync(60_000)
      await failed
      expect(waiting.mock.calls).toEqual([[true], [false]])
      gate.finish()
      await owner
      expect(await queue.run('c', ['one'], undefined, noop, async () => 3)).toBe(3)
      expect(execute).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('取消多资源请求后立即唤醒可执行项，取消持有者不提前释放', async () => {
    const queue = new AgentWriteCoordinator()
    const gate = deferred()
    const owner = queue.run('a', ['one'], undefined, noop, () => gate.pending)
    const abort = new AbortController()
    const waiter = queue.run('b', ['two', 'one'], abort.signal, noop, async () => 2)
    const next = queue.run('c', ['two'], undefined, noop, async () => 3)
    abort.abort()
    await expect(waiter).rejects.toThrow('取消')
    expect(await next).toBe(3)
    queue.cancelSession('a')
    const cancelled = queue.run('d', ['one'], undefined, noop, async () => 4)
    queue.cancelSession('d')
    await expect(cancelled).rejects.toThrow('取消')
    gate.finish()
    await owner
    await expect(queue.run('e', ['one'], undefined, noop, async () => { throw Error('失败') })).rejects.toThrow('失败')
    expect(await queue.run('f', ['one'], undefined, noop, async () => 5)).toBe(5)
  })

  it('交叠扫描双向停止归因，不影响相邻目录及后续回合', () => {
    const queue = new AgentWriteCoordinator()
    const a = queue.beginScan('project', 'a')
    const b = queue.beginScan('project/sub', 'b')
    const c = queue.beginScan('project-2', 'c')
    expect([a.ambiguous, b.ambiguous, c.ambiguous]).toEqual([true, true, false])
    queue.endScan(a)
    queue.endScan(b)
    const next = queue.beginScan('project', 'a')
    expect(next.ambiguous).toBe(false)
    queue.exclude(['one'], 'b')
    expect(next.excluded.has('one')).toBe(true)
  })

  it('区分 Shell 的输出路径、输入内容和 Git 仓库', () => {
    const ps = powerShellWrites({ status: 'ok', nodes: [
      { type: 'CommandAst', text: '', cmd: 'Set-Content', elems: [
        { kind: 'arg', val: 'Set-Content' }, { kind: 'param', name: 'Value' },
        { kind: 'arg', val: 'text', argType: 'StringConstantExpressionAst' },
        { kind: 'param', name: 'LiteralPath' },
        { kind: 'arg', val: 'a b.txt', argType: 'StringConstantExpressionAst' }
      ] },
      { type: 'FileRedirectionAst', text: '', target: '$out', locType: 'VariableExpressionAst' }
    ] })
    expect(ps.files).toEqual(['a b.txt'])
    const bash = bashWrites([
      { tokens: ['git', '-C', 'repo', 'add', '.'], piped: false, writeRedirects: ['log.txt'], readRedirects: ['input'] }
    ], null)
    expect(bash.gitDirs).toEqual(['repo'])
    expect(bash.files).toEqual(['log.txt'])
  })
})
