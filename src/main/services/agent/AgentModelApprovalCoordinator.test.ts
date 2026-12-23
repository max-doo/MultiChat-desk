import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Api, Model } from '@earendil-works/pi-ai'
import {
  APPROVAL_EXPLANATION_CHAR_LIMIT,
  APPROVAL_RECENT_TOOL_CALL_COUNT,
  APPROVAL_SCRIPT_FILE_CHAR_LIMIT,
  APPROVAL_USER_MESSAGE_COUNT
} from '../modelApprovalService'
import {
  AgentModelApprovalCoordinator,
  type ApprovalActiveSessionHandle,
  type ApprovalBranchEntry,
  type ApprovalModelRegistryLike
} from './AgentModelApprovalCoordinator'

const FAKE_MODEL = { provider: 'openai', id: 'guard' } as unknown as Model<Api>

function createFakeStore(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  return {
    get: (key: string) => data.get(key),
    set: (key: string, value: unknown) => {
      data.set(key, value)
    }
  }
}

function textResult(text: string) {
  return { result: async () => ({ content: [{ type: 'text', text }], stopReason: 'stop' }) }
}

function createHarness(opts: {
  config?: { modelOverride: string | null; thinkingLevel?: string | null }
  registry?: ApprovalModelRegistryLike | null
  activeMap?: Map<string, ApprovalActiveSessionHandle>
  timeoutImpl?: <T>(p: Promise<T>, ms: number, label?: string) => Promise<T>
}) {
  const store = createFakeStore(
    opts.config ? { agent_model_approval: opts.config } : undefined
  )
  const coordinator = new AgentModelApprovalCoordinator({
    store,
    getModelRegistry: () => (opts.registry === undefined ? null : opts.registry),
    findConfiguredModel: (ref) =>
      ref === 'openai/guard' && opts.registry !== null ? FAKE_MODEL : undefined,
    levelsForModel: (m) => (m ? ['off', 'low'] : []),
    resolveThinkingLevelForModel: (_m, cfg, preferred) => (cfg === 'low' ? 'low' : preferred),
    withTimeout: opts.timeoutImpl ?? ((p) => p),
    getActiveSession: (id) => opts.activeMap?.get(id),
    extractUserText: (content) => (typeof content === 'string' ? content : '')
  })
  return { coordinator, store }
}

function makeActive(branch: ApprovalBranchEntry[] = []): ApprovalActiveSessionHandle {
  return {
    session: {
      sessionManager: {
        getBranch: () => branch
      }
    }
  }
}

describe('AgentModelApprovalCoordinator', () => {
  let cwd: string

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'multideck-approval-'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    await rm(cwd, { recursive: true, force: true })
  })

  it('fails closed (returns null) on error, timeout, or malformed JSON', async () => {
    const throwing = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: {
        find: () => FAKE_MODEL,
        streamSimple: () => {
          throw new Error('network down')
        }
      }
    })
    expect(
      await throwing.coordinator.tryModelApproval('s1', {
        toolName: 'bash',
        args: { command: 'echo hi' },
        cwd
      })
    ).toBeNull()
    expect(throwing.coordinator.getModelApprovalConfig().lastFailure?.reason).toContain('network down')

    const timedOut = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: { find: () => FAKE_MODEL, streamSimple: () => ({ result: () => new Promise(() => {}) }) },
      timeoutImpl: (_p, _ms, label) => Promise.reject(new Error(label ?? 'timeout'))
    })
    expect(
      await timedOut.coordinator.tryModelApproval('s1', {
        toolName: 'bash',
        args: { command: 'echo hi' },
        cwd
      })
    ).toBeNull()

    const badJson = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: { find: () => FAKE_MODEL, streamSimple: () => textResult('not-json-at-all') }
    })
    expect(
      await badJson.coordinator.tryModelApproval('s1', {
        toolName: 'bash',
        args: { command: 'echo hi' },
        cwd
      })
    ).toBeNull()
  })

  it('filters verdict leaks and truncates explanation in explainApproval without outer try/catch swallowing bugs', async () => {
    const leakWord = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: { find: () => FAKE_MODEL, streamSimple: () => textResult('APPROVE') }
    })
    expect(
      await leakWord.coordinator.explainApproval('s1', { toolName: 'bash', args: { command: 'ls' }, cwd })
    ).toBeNull()

    const leakJson = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: {
        find: () => FAKE_MODEL,
        streamSimple: () => textResult('```text\n{"verdict":"deny","reason":"nope"}\n```')
      }
    })
    expect(
      await leakJson.coordinator.explainApproval('s1', { toolName: 'bash', args: { command: 'ls' }, cwd })
    ).toBeNull()

    const longText = '说'.repeat(APPROVAL_EXPLANATION_CHAR_LIMIT + 30)
    const valid = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: { find: () => FAKE_MODEL, streamSimple: () => textResult(longText) }
    })
    const explained = await valid.coordinator.explainApproval('s1', {
      toolName: 'bash',
      args: { command: 'ls' },
      cwd
    })
    expect(explained).toBe(`${'说'.repeat(APPROVAL_EXPLANATION_CHAR_LIMIT)}…`)

    // Confirm no outer try/catch swallows unexpected thrown errors from buildApprovalPromptInput/getActiveSession
    const brokenDeps = new AgentModelApprovalCoordinator({
      store: createFakeStore({ agent_model_approval: { modelOverride: 'openai/guard' } }),
      getModelRegistry: () => ({ find: () => FAKE_MODEL, streamSimple: () => textResult('ok') }),
      findConfiguredModel: () => FAKE_MODEL,
      levelsForModel: () => ['off'],
      resolveThinkingLevelForModel: () => 'off',
      withTimeout: (p) => p,
      getActiveSession: () => {
        throw new Error('unexpected host crash')
      },
      extractUserText: () => ''
    })
    await expect(
      brokenDeps.explainApproval('s1', { toolName: 'bash', args: { command: 'ls' }, cwd })
    ).rejects.toThrow('unexpected host crash')
  })

  it('enforces 3-consecutive-denial breaker and resets counter on approve or ask', async () => {
    const active = makeActive()
    const streamSimple = vi
      .fn()
      .mockImplementationOnce(() => textResult('{"verdict":"deny","reason":"d1"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"deny","reason":"d2"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"ask","reason":"unsure"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"deny","reason":"d3"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"approve","reason":"ok"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"deny","reason":"x1"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"deny","reason":"x2"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"deny","reason":"x3"}'))

    const { coordinator } = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: { find: () => FAKE_MODEL, streamSimple },
      activeMap: new Map([['s1', active]])
    })

    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'c1' }, cwd }))?.kind).toBe('deny')
    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'c2' }, cwd }))?.kind).toBe('deny')
    // ask resets consecutiveModelDenials back to 0
    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'c3' }, cwd }))?.kind).toBe('ask')
    expect(active.consecutiveModelDenials).toBe(0)

    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'c4' }, cwd }))?.kind).toBe('deny')
    expect(active.consecutiveModelDenials).toBe(1)
    // approve resets consecutiveModelDenials back to 0
    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'c5' }, cwd }))?.kind).toBe('approve')
    expect(active.consecutiveModelDenials).toBe(0)

    // 3 consecutive denials trigger breaker -> 4th call returns null without hitting model
    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'x1' }, cwd }))?.kind).toBe('deny')
    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'x2' }, cwd }))?.kind).toBe('deny')
    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'x3' }, cwd }))?.kind).toBe('deny')
    const callsBeforeBreaker = streamSimple.mock.calls.length
    expect(await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'x4' }, cwd })).toBeNull()
    expect(streamSimple).toHaveBeenCalledTimes(callsBeforeBreaker)
  })

  it('caches approve and deny for 5s but never caches ask', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T12:00:00Z'))
    const active = makeActive()
    const streamSimple = vi
      .fn()
      .mockImplementationOnce(() => textResult('{"verdict":"approve","reason":"safe"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"deny","reason":"unsafe"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"ask","reason":"needs human"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"ask","reason":"needs human again"}'))
      .mockImplementationOnce(() => textResult('{"verdict":"approve","reason":"after ttl"}'))

    const { coordinator } = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: { find: () => FAKE_MODEL, streamSimple },
      activeMap: new Map([['s1', active]])
    })

    // approve cached within 5s
    expect(await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'ok' }, cwd })).toEqual({ kind: 'approve' })
    expect(await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'ok' }, cwd })).toEqual({ kind: 'approve' })
    expect(streamSimple).toHaveBeenCalledTimes(1)

    // deny cached within 5s
    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'bad' }, cwd }))?.kind).toBe('deny')
    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'bad' }, cwd }))?.kind).toBe('deny')
    expect(streamSimple).toHaveBeenCalledTimes(2)

    // ask is NEVER cached
    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'maybe' }, cwd }))?.kind).toBe('ask')
    expect((await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'maybe' }, cwd }))?.kind).toBe('ask')
    expect(streamSimple).toHaveBeenCalledTimes(4)

    // after 5s TTL expires, cached approve re-queries model
    vi.advanceTimersByTime(5_001)
    expect(await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'ok' }, cwd })).toEqual({ kind: 'approve' })
    expect(streamSimple).toHaveBeenCalledTimes(5)
  })

  it('enforces fail-closed script budget, binary marker, unreadable marker, and truncated placeholder', async () => {
    await writeFile(join(cwd, 'ok.py'), 'print("hello")', 'utf8')
    await writeFile(join(cwd, 'big.py'), 'x'.repeat(APPROVAL_SCRIPT_FILE_CHAR_LIMIT + 10), 'utf8')
    await writeFile(join(cwd, 'bin.py'), Buffer.from([0x61, 0x00, 0x62]))
    await writeFile(join(cwd, 'a1.py'), 'a'.repeat(5_500), 'utf8')
    await writeFile(join(cwd, 'a2.py'), 'b'.repeat(5_500), 'utf8')
    await writeFile(join(cwd, 'a3.py'), 'c'.repeat(2_000), 'utf8')
    // Also create extra scripts to trigger truncated candidate marker
    for (let i = 1; i <= 10; i++) {
      await writeFile(join(cwd, `t${i}.py`), `print(${i})`, 'utf8')
    }

    const prompts: string[] = []
    const streamSimple = vi.fn((_m: unknown, ctx: { messages: Array<{ content: Array<{ text: string }> }> }) => {
      prompts.push(ctx.messages[0].content[0].text)
      return textResult('{"verdict":"approve","reason":"ok"}')
    })
    const { coordinator } = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: { find: () => FAKE_MODEL, streamSimple }
    })

    await coordinator.tryModelApproval('s1', {
      toolName: 'bash',
      args: { command: 'python ok.py && python big.py && python bin.py && python missing.py' },
      cwd
    })
    const p1 = prompts[0]
    expect(p1).toContain('print("hello")')
    expect(p1).toContain('file too large')
    expect(p1).not.toContain('x'.repeat(200))
    expect(p1).toContain('binary file')
    expect(p1).toContain('file not found or unreadable')

    await coordinator.tryModelApproval('s1', {
      toolName: 'bash',
      args: { command: 'python a1.py && python a2.py && python a3.py' },
      cwd
    })
    expect(prompts[1]).toContain('aggregate script budget exceeded')
    expect(prompts[1]).not.toContain('c'.repeat(200))

    await coordinator.tryModelApproval('s1', {
      toolName: 'bash',
      args: {
        command: Array.from({ length: 10 }, (_, i) => `python t${i + 1}.py`).join(' && ')
      },
      cwd
    })
    expect(prompts[2]).toContain('(additional scripts)')
  })

  it('trims recent user messages and tool calls in order while excluding pending toolCallId', async () => {
    const branch: ApprovalBranchEntry[] = []
    for (let i = 1; i <= APPROVAL_USER_MESSAGE_COUNT + 3; i++) {
      branch.push({ id: `u${i}`, type: 'message', message: { role: 'user', content: `msg-${i}` } })
    }
    const calls = Array.from({ length: APPROVAL_RECENT_TOOL_CALL_COUNT + 3 }, (_, i) => ({
      type: 'toolCall',
      id: `tc-${i + 1}`,
      name: `tool_${i + 1}`,
      arguments: { idx: i + 1 }
    }))
    calls.push({ type: 'toolCall', id: 'pending-id', name: 'should_skip', arguments: { idx: 999 } })
    branch.push({ id: 'a1', type: 'message', message: { role: 'assistant', content: calls } })

    let capturedPrompt = ''
    const { coordinator } = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: {
        find: () => FAKE_MODEL,
        streamSimple: (_m, ctx) => {
          capturedPrompt = ctx.messages[0].content[0].text
          return textResult('{"verdict":"approve","reason":"ok"}')
        }
      },
      activeMap: new Map([['s1', makeActive(branch)]])
    })

    await coordinator.tryModelApproval('s1', {
      toolName: 'bash',
      toolCallId: 'pending-id',
      args: { command: 'echo ok' },
      cwd
    })

    expect(capturedPrompt).not.toContain('msg-1')
    expect(capturedPrompt).toContain(`msg-${APPROVAL_USER_MESSAGE_COUNT + 3}`)
    expect(capturedPrompt).not.toContain('name="tool_1"')
    expect(capturedPrompt).not.toContain('should_skip')
    expect(capturedPrompt).toContain(`name="tool_${APPROVAL_RECENT_TOOL_CALL_COUNT + 3}"`)
  })

  it('clears lastModelApprovalFailure when config changes and reports testModelApproval verdict', async () => {
    const streamSimple = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('bad key')
      })
      .mockImplementationOnce(() => textResult('{"verdict":"approve","reason":"clean"}'))
    const { coordinator } = createHarness({
      config: { modelOverride: 'openai/guard' },
      registry: { find: () => FAKE_MODEL, streamSimple }
    })

    await coordinator.tryModelApproval('s1', { toolName: 'bash', args: { command: 'ls' }, cwd })
    expect(coordinator.getModelApprovalConfig().lastFailure?.reason).toContain('bad key')

    coordinator.setModelApprovalConfig({ thinkingLevel: 'low' })
    expect(coordinator.getModelApprovalConfig().lastFailure).toBeNull()

    const tested = await coordinator.testModelApproval()
    expect(tested).toMatchObject({ ok: true, verdict: 'approve', reason: 'clean' })
  })
})
