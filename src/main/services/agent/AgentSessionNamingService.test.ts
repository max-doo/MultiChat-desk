import { describe, expect, it, vi } from 'vitest'
import type { Api, Model } from '@earendil-works/pi-ai'
import {
  AgentSessionNamingService,
  type NamingActiveSessionHandle,
  type NamingModelRegistryLike,
  type NamingSessionManagerLike
} from './AgentSessionNamingService'

const FAKE_MODEL = { provider: 'openai', id: 'gpt-mini' } as unknown as Model<Api>

function createFakeStore(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  return {
    get: (key: string) => data.get(key),
    set: (key: string, value: unknown) => {
      data.set(key, value)
    }
  }
}

function createFakeActiveSession(opts?: {
  name?: string
  firstUserTurnText?: string
  branchText?: string
}): { active: NamingActiveSessionHandle; setSessionName: ReturnType<typeof vi.fn> } {
  let currentName = opts?.name
  const setSessionName = vi.fn((n: string) => {
    currentName = n
  })
  const manager: NamingSessionManagerLike = {
    getSessionName: () => currentName,
    getBranch: () =>
      opts?.branchText
        ? [{ id: 'e1', type: 'message', message: { role: 'user', content: opts.branchText } }]
        : [],
    appendSessionInfo: (n: string) => {
      currentName = n
    }
  }
  const active: NamingActiveSessionHandle = {
    session: { sessionManager: manager, setSessionName },
    firstUserTurnText: opts?.firstUserTurnText
  }
  return { active, setSessionName }
}

function createHarness(opts?: {
  config?: { modelOverride: string | null; thinkingLevel?: string | null }
  registry?: NamingModelRegistryLike | null
  activeMap?: Map<string, NamingActiveSessionHandle>
  listSessions?: Array<{ id: string; title: string; name?: string }>
  diskFiles?: Record<string, NamingSessionManagerLike>
  timeoutImpl?: <T>(p: Promise<T>, ms: number, label?: string) => Promise<T>
}) {
  const store = createFakeStore(
    opts?.config ? { agent_session_naming: opts.config } : undefined
  )
  const activeMap = opts?.activeMap ?? new Map<string, NamingActiveSessionHandle>()
  const service = new AgentSessionNamingService({
    store,
    sessionsDir: '/tmp/sessions',
    getPi: async () => ({
      SessionManager: {
        open: (filePath: string) => {
          const mgr = opts?.diskFiles?.[filePath]
          if (!mgr) throw new Error(`missing ${filePath}`)
          return mgr
        }
      }
    }),
    getModelRegistry: () => (opts?.registry === undefined ? null : opts.registry),
    findConfiguredModel: (ref) =>
      ref === 'openai/gpt-mini' && opts?.registry !== null ? FAKE_MODEL : undefined,
    levelsForModel: (model) => (model ? ['off', 'low'] : []),
    resolveThinkingLevelForModel: (_model, configured, preferred) =>
      configured === 'low' ? 'low' : preferred,
    withTimeout:
      opts?.timeoutImpl ??
      (<T>(promise: Promise<T>) => promise),
    getActiveSession: (id) => activeMap.get(id),
    extractUserText: (content) => (typeof content === 'string' ? content : ''),
    findSessionFile: async (id) => (opts?.diskFiles?.[id] ? id : undefined),
    listSessions: async () => opts?.listSessions ?? []
  })
  return { service, store, activeMap }
}

function textResponse(text: string) {
  return { result: async () => ({ content: [{ type: 'text', text }], stopReason: 'stop' }) }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setImmediate(r))
  }
}

describe('AgentSessionNamingService', () => {
  it('covers all resolveSessionNamingModel failure branches', async () => {
    const unconfigured = createHarness({ config: { modelOverride: null } })
    await expect(unconfigured.service.generateSessionTitle('s1')).rejects.toThrow(/请先设置/)

    const uninit = createHarness({
      config: { modelOverride: 'openai/gpt-mini' },
      registry: null
    })
    await expect(uninit.service.generateSessionTitle('s1')).rejects.toThrow(/尚未就绪/)

    const invalidRef = createHarness({
      config: { modelOverride: 'bad-ref' },
      registry: { find: () => undefined, streamSimple: vi.fn() }
    })
    // normalizeSessionNamingConfig clears malformed modelOverride -> unconfigured error
    await expect(invalidRef.service.generateSessionTitle('s1')).rejects.toThrow(/请先设置/)

    const missingModel = createHarness({
      config: { modelOverride: 'openai/missing' },
      registry: { find: () => undefined, streamSimple: vi.fn() }
    })
    await expect(missingModel.service.generateSessionTitle('s1')).rejects.toThrow(/当前不可用/)
  })

  it('guards against manual rename and active session replacement races', async () => {
    let resolveCall!: (value: unknown) => void
    const streamSimple = vi.fn(() => ({
      result: () =>
        new Promise((resolve) => {
          resolveCall = resolve
        })
    }))
    const { active, setSessionName } = createFakeActiveSession({ firstUserTurnText: '整理周报' })
    const activeMap = new Map([['s1', active]])
    const { service } = createHarness({
      config: { modelOverride: 'openai/gpt-mini' },
      registry: { find: () => FAKE_MODEL, streamSimple },
      activeMap
    })

    service.maybeGenerateSessionTitle('s1', active, '整理周报')
    expect(active.titleGenerationAttempted).toBe(true)
    expect(active.titleGenerationInFlight).toBe(true)

    // Replace active session entry while call is in flight
    const replacement = createFakeActiveSession({ firstUserTurnText: 'new' }).active
    activeMap.set('s1', replacement)
    resolveCall({ content: [{ type: 'text', text: '{"title":"周报整理"}' }], stopReason: 'stop' })
    await flushMicrotasks()

    expect(setSessionName).not.toHaveBeenCalled()
    expect(active.titleGenerationInFlight).toBe(false)

    // Manual session_info rename before response settles
    const session2 = createFakeActiveSession({ firstUserTurnText: '写脚本' })
    activeMap.set('s2', session2.active)
    const streamSimple2 = vi.fn(() => ({
      result: () =>
        new Promise((resolve) => {
          resolveCall = resolve
        })
    }))
    const h2 = createHarness({
      config: { modelOverride: 'openai/gpt-mini' },
      registry: { find: () => FAKE_MODEL, streamSimple: streamSimple2 },
      activeMap
    })
    h2.service.maybeGenerateSessionTitle('s2', session2.active, '写脚本')
    // Simulate user renaming while AI request is in flight
    session2.active.session.setSessionName('用户手填标题')
    session2.setSessionName.mockClear()
    resolveCall({ content: [{ type: 'text', text: '{"title":"AI标题"}' }], stopReason: 'stop' })
    await flushMicrotasks()
    expect(session2.setSessionName).not.toHaveBeenCalled()
    expect(session2.active.titleGenerationInFlight).toBe(false)
  })

  it('batch-names untitled sessions, excludes excludeSessionId, and clears lastNamingFailure on success', async () => {
    const appendSessionInfo = vi.fn()
    const streamSimple = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('temporary network hiccup')
      })
      .mockImplementationOnce(() => textResponse('{"title":"CSV日期排序脚本"}'))

    const s1 = createFakeActiveSession({ firstUserTurnText: 'CSV排序' })
    const activeMap = new Map([['s1', s1.active]])
    const diskMgr: NamingSessionManagerLike = {
      getSessionName: () => undefined,
      getBranch: () => [{ id: 'u1', type: 'message', message: { role: 'user', content: '离线消息' } }],
      appendSessionInfo
    }

    const { service } = createHarness({
      config: { modelOverride: 'openai/gpt-mini' },
      registry: { find: () => FAKE_MODEL, streamSimple },
      activeMap,
      diskFiles: { 's-disk': diskMgr },
      listSessions: [
        { id: 's-excluded', title: '排除我' },
        { id: 's-named', title: '已有标题', name: '自定义' },
        { id: 's-empty', title: '新会话' },
        { id: 's1', title: 'CSV排序' },
        { id: 's-disk', title: '离线消息' }
      ]
    })

    // First record a failure via testSessionNamingModel / generateSessionTitle
    const failStream = vi.fn(() => {
      throw new Error('boom')
    })
    const failing = createHarness({
      config: { modelOverride: 'openai/gpt-mini' },
      registry: { find: () => FAKE_MODEL, streamSimple: failStream },
      activeMap
    })
    await expect(failing.service.generateSessionTitle('s1')).rejects.toThrow(/boom/)
    expect(failing.service.getSessionNamingConfig().lastFailure?.reason).toContain('boom')
    expect(failStream).toHaveBeenCalledTimes(2) // retried once

    const batch = await service.nameUntitledSessions('s-excluded')
    expect(batch).toEqual({ total: 2, renamed: 1, skipped: 0, failed: 1 })
    expect(s1.setSessionName).toHaveBeenCalledWith('CSV日期排序脚本')
    expect(s1.active.title).toBe('CSV日期排序脚本')
    expect(service.getSessionNamingConfig().lastFailure?.reason).toBeDefined()

    // Succeeding afterwards clears lastNamingFailure
    streamSimple.mockImplementationOnce(() => textResponse('{"title":"离线会话标题"}'))
    const batch2 = await service.nameUntitledSessions('s-excluded')
    expect(batch2.renamed).toBe(1)
    expect(appendSessionInfo).toHaveBeenCalledWith('离线会话标题')
    expect(service.getSessionNamingConfig().lastFailure).toBeNull()
  })

  it('returns structured error on timeout in testSessionNamingModel', async () => {
    const streamSimple = vi.fn(() => ({ result: () => new Promise(() => {}) }))
    const { service } = createHarness({
      config: { modelOverride: 'openai/gpt-mini' },
      registry: { find: () => FAKE_MODEL, streamSimple },
      timeoutImpl: (_p, _ms, label) => Promise.reject(new Error(label ?? 'timeout'))
    })
    const res = await service.testSessionNamingModel()
    expect(res.ok).toBe(false)
    expect(res.error).toContain('timed out')
  })
})
