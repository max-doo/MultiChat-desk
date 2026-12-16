import { describe, expect, it, vi } from 'vitest'
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  Model,
  SimpleStreamOptions
} from '@earendil-works/pi-ai'
import type {
  AgentModelConnectivityEvent,
  AgentThinkingLevel
} from '../../shared/types/agentRuntime'
import { redactCredential } from './redact'
import {
  ModelConnectivityService,
  classifyConnectivityError,
  modelConnectivityKey,
  sanitizeConnectivityError,
  type ModelConnectivityHost
} from './modelConnectivityService'

function makeModel(provider: string, id: string, reasoning = false): Model<Api> {
  return {
    id,
    name: id,
    api: 'openai-completions',
    provider,
    baseUrl: 'https://example.com/v1',
    reasoning,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4096
  }
}

function makeAssistantMessage(
  model: Model<Api>,
  overrides: Partial<AssistantMessage> = {}
): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'ok' }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason: 'stop',
    timestamp: Date.now(),
    ...overrides
  }
}

function createFakeStream(
  driver: (
    emit: (event: AssistantMessageEvent) => void,
    options?: SimpleStreamOptions
  ) => Promise<AssistantMessage>,
  options?: SimpleStreamOptions
): AssistantMessageEventStream {
  const queue: AssistantMessageEvent[] = []
  let done = false
  let notify: (() => void) | null = null

  const emit = (event: AssistantMessageEvent): void => {
    if (done) return
    queue.push(event)
    notify?.()
    notify = null
  }

  const finalPromise = driver(emit, options).finally(() => {
    done = true
    notify?.()
    notify = null
  })

  return {
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (queue.length > 0) {
          yield queue.shift()!
        } else if (done) {
          return
        } else {
          await new Promise<void>((resolve) => {
            notify = resolve
          })
        }
      }
    },
    result: () => finalPromise
  } as unknown as AssistantMessageEventStream
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 25))
}

describe('classifyConnectivityError & sanitizeConnectivityError', () => {
  it('classifies common HTTP and network error shapes into structured summaries', () => {
    expect(classifyConnectivityError(new Error('401 Unauthorized: invalid api key')).errorCode).toBe(
      'auth'
    )
    expect(classifyConnectivityError(new Error('HTTP 403 Forbidden: region not allowed')).errorCode).toBe(
      'permission'
    )
    expect(classifyConnectivityError(new Error('404 model_not_found: gpt-99')).errorCode).toBe(
      'model_not_found'
    )
    expect(classifyConnectivityError(new Error('429 Too Many Requests: rate limit')).errorCode).toBe(
      'rate_limit'
    )
    const creditErr = classifyConnectivityError(new Error('402 Payment Required: insufficient balance'))
    expect(creditErr.errorCode).toBe('rate_limit')
    expect(creditErr.errorSummary).toContain('402')

    expect(classifyConnectivityError(new Error('400 Bad Request: unsupported param')).errorCode).toBe(
      'bad_request'
    )
    expect(classifyConnectivityError(new Error('503 Service Unavailable: upstream overloaded')).errorCode).toBe(
      'server'
    )
    expect(classifyConnectivityError(new Error('connect ECONNREFUSED 127.0.0.1:11434')).errorCode).toBe(
      'network'
    )
    expect(classifyConnectivityError(new Error('ETIMEDOUT')).errorCode).toBe('timeout')
    expect(classifyConnectivityError(new Error('aborted'), true).errorCode).toBe('timeout')
    expect(classifyConnectivityError(new Error('unexpected glitch')).errorCode).toBe('unknown')
  })

  it('redacts API keys, bearer tokens, and registered runtime credentials', () => {
    redactCredential('custom-secret-token-xyz-9876')
    const sanitized = sanitizeConnectivityError(
      new Error(
        '401 Unauthorized sk-1234567890abcdef1234 Bearer super-secret-jwt custom-secret-token-xyz-9876'
      )
    )
    expect(sanitized).not.toContain('sk-1234567890abcdef1234')
    expect(sanitized).not.toContain('super-secret-jwt')
    expect(sanitized).not.toContain('custom-secret-token-xyz-9876')
    expect(sanitized).toContain('[redacted]')
  })
})

describe('ModelConnectivityService', () => {
  it('marks streaming model with text delta as ok and captures ttftMs, latencyMs, and responseModel', async () => {
    const model = makeModel('openai', 'gpt-4o')
    const events: AgentModelConnectivityEvent[] = []
    let capturedOptions: SimpleStreamOptions | undefined

    const host: ModelConnectivityHost = {
      findModel: (p, m) => (p === 'openai' && m === 'gpt-4o' ? model : undefined),
      hasConfiguredAuth: () => true,
      getApiKeyAndHeaders: async () => ({ ok: true }),
      resolveThinkingLevel: () => 'off',
      streamSimple: (m, _ctx, opts) => {
        capturedOptions = opts
        const msg = makeAssistantMessage(m, { responseModel: 'gpt-4o-2024-11-20' })
        return createFakeStream(async (emit) => {
          emit({ type: 'start', partial: msg })
          await new Promise((r) => setTimeout(r, 15))
          emit({ type: 'text_delta', contentIndex: 0, delta: 'ok', partial: msg })
          emit({ type: 'done', reason: 'stop', message: msg })
          return msg
        }, opts)
      },
      onEvent: (ev) => events.push(ev)
    }

    const service = new ModelConnectivityService(host)
    service.startTest([{ providerId: 'openai', modelId: 'gpt-4o' }])
    await flushAsync()

    const state = service.getState()
    const res = state.results[modelConnectivityKey('openai', 'gpt-4o')]
    expect(res?.status).toBe('ok')
    expect(res?.latencyMs).toBeGreaterThan(0)
    expect(res?.ttftMs).toBeGreaterThan(0)
    expect(res?.responseModel).toBe('gpt-4o-2024-11-20')
    expect(capturedOptions?.maxTokens).toBe(16)
    expect(capturedOptions?.maxRetries).toBe(0)
    expect(capturedOptions?.cacheRetention).toBe('none')
    expect(capturedOptions?.disableContinuation).toBe(true)
    expect(events.some((e) => e.kind === 'item' && e.result?.status === 'ok')).toBe(true)
  })

  it('treats stopReason length with output text as ok, and empty done as empty_response error', async () => {
    const mLen = makeModel('openai', 'gpt-len')
    const mEmpty = makeModel('openai', 'gpt-empty')
    const host: ModelConnectivityHost = {
      findModel: (_p, id) => (id === 'gpt-len' ? mLen : id === 'gpt-empty' ? mEmpty : undefined),
      hasConfiguredAuth: () => true,
      getApiKeyAndHeaders: async () => ({ ok: true }),
      resolveThinkingLevel: () => 'off',
      streamSimple: (m, _ctx, opts) =>
        createFakeStream(async (emit) => {
          if (m.id === 'gpt-len') {
            const msg = makeAssistantMessage(m, { stopReason: 'length' })
            emit({ type: 'text_delta', contentIndex: 0, delta: 'o', partial: msg })
            emit({ type: 'done', reason: 'length', message: msg })
            return msg
          }
          const emptyMsg = makeAssistantMessage(m, { content: [] })
          emit({ type: 'done', reason: 'stop', message: emptyMsg })
          return emptyMsg
        }, opts),
      onEvent: () => undefined
    }

    const service = new ModelConnectivityService(host)
    service.startTest([
      { providerId: 'openai', modelId: 'gpt-len' },
      { providerId: 'openai', modelId: 'gpt-empty' }
    ])
    await flushAsync()

    const results = service.getState().results
    expect(results['openai:gpt-len']?.status).toBe('ok')
    expect(results['openai:gpt-empty']?.status).toBe('error')
    expect(results['openai:gpt-empty']?.errorCode).toBe('empty_response')
  })

  it('early-confirms and aborts forced-reasoning models once >= 16 thinking chars arrive', async () => {
    const model = makeModel('anthropic', 'claude-thinking', true)
    let aborted = false
    let capturedThinking: AgentThinkingLevel | undefined
    let capturedMaxTokens: number | undefined

    const host: ModelConnectivityHost = {
      findModel: () => model,
      hasConfiguredAuth: () => true,
      getApiKeyAndHeaders: async () => ({ ok: true }),
      resolveThinkingLevel: () => 'minimal',
      streamSimple: (m, _ctx, opts) => {
        capturedThinking = opts?.reasoning as AgentThinkingLevel | undefined
        capturedMaxTokens = opts?.maxTokens
        const msg = makeAssistantMessage(m)
        return createFakeStream(async (emit) => {
          opts?.signal?.addEventListener('abort', () => {
            aborted = true
          })
          emit({ type: 'start', partial: msg })
          emit({
            type: 'thinking_delta',
            contentIndex: 0,
            delta: 'Let me think step by step about this prompt',
            partial: msg
          })
          // Wait for abort instead of emitting done, verifying early-confirm finishes cleanly.
          await new Promise((r) => setTimeout(r, 40))
          throw new Error('aborted after early confirm')
        }, opts)
      },
      onEvent: () => undefined
    }

    const service = new ModelConnectivityService(host)
    service.startTest([{ providerId: 'anthropic', modelId: 'claude-thinking' }])
    await flushAsync()

    const res = service.getState().results['anthropic:claude-thinking']
    expect(capturedThinking).toBe('minimal')
    expect(capturedMaxTokens).toBe(64)
    expect(aborted).toBe(true)
    expect(res?.status).toBe('ok')
  })

  it('fast-fails unconfigured auth without calling streamSimple, while allowing keyless local gateways', async () => {
    const mNoAuth = makeModel('openai', 'gpt-4o')
    const mLocal = makeModel('ollama', 'qwen3')
    const streamSpy = vi.fn((m: Model<Api>, _ctx: unknown, opts?: SimpleStreamOptions) => {
      const msg = makeAssistantMessage(m)
      return createFakeStream(async (emit) => {
        emit({ type: 'text_delta', contentIndex: 0, delta: 'ok', partial: msg })
        emit({ type: 'done', reason: 'stop', message: msg })
        return msg
      }, opts)
    })

    const host: ModelConnectivityHost = {
      findModel: (p, id) => (p === 'openai' && id === 'gpt-4o' ? mNoAuth : mLocal),
      hasConfiguredAuth: () => false,
      getApiKeyAndHeaders: async (m) =>
        m.provider === 'ollama'
          ? { ok: true }
          : { ok: false, error: 'No API key found for "openai"' },
      resolveThinkingLevel: () => 'off',
      streamSimple: streamSpy as ModelConnectivityHost['streamSimple'],
      onEvent: () => undefined
    }

    const service = new ModelConnectivityService(host)
    service.startTest([
      { providerId: 'openai', modelId: 'gpt-4o' },
      { providerId: 'ollama', modelId: 'qwen3' }
    ])
    await flushAsync()

    const results = service.getState().results
    expect(results['openai:gpt-4o']?.status).toBe('error')
    expect(results['openai:gpt-4o']?.errorCode).toBe('auth')
    expect(results['ollama:qwen3']?.status).toBe('ok')
    expect(streamSpy).toHaveBeenCalledTimes(1)
  })

  it('aborts and marks timeout when probe exceeds timeoutMs', async () => {
    const model = makeModel('openai', 'slow-model')
    const host: ModelConnectivityHost = {
      findModel: () => model,
      hasConfiguredAuth: () => true,
      getApiKeyAndHeaders: async () => ({ ok: true }),
      resolveThinkingLevel: () => 'off',
      streamSimple: (_m, _ctx, opts) =>
        createFakeStream(
          () =>
            new Promise((_resolve, reject) => {
              opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
            }),
          opts
        ),
      onEvent: () => undefined
    }

    const service = new ModelConnectivityService(host, { probeTimeoutMs: 30 })
    service.startTest([{ providerId: 'openai', modelId: 'slow-model' }])
    await new Promise((r) => setTimeout(r, 70))

    const res = service.getState().results['openai:slow-model']
    expect(res?.status).toBe('error')
    expect(res?.errorCode).toBe('timeout')
  })

  it('enforces maxGlobalConcurrency=4 and maxPerProviderConcurrency=2, and supports cancellation & clearResults', async () => {
    const models = [
      makeModel('p1', 'm1'),
      makeModel('p1', 'm2'),
      makeModel('p1', 'm3'),
      makeModel('p2', 'm1'),
      makeModel('p2', 'm2'),
      makeModel('p2', 'm3')
    ]

    let currentGlobal = 0
    let maxGlobalSeen = 0
    const currentByProvider: Record<string, number> = {}
    const maxByProvider: Record<string, number> = {}
    const pendingResolvers: Array<() => void> = []

    const host: ModelConnectivityHost = {
      findModel: (p, id) => models.find((m) => m.provider === p && m.id === id),
      hasConfiguredAuth: () => true,
      getApiKeyAndHeaders: async () => ({ ok: true }),
      resolveThinkingLevel: () => 'off',
      streamSimple: (m, _ctx, opts) =>
        createFakeStream(async (emit) => {
          currentGlobal += 1
          maxGlobalSeen = Math.max(maxGlobalSeen, currentGlobal)
          currentByProvider[m.provider] = (currentByProvider[m.provider] ?? 0) + 1
          maxByProvider[m.provider] = Math.max(
            maxByProvider[m.provider] ?? 0,
            currentByProvider[m.provider]
          )
          await new Promise<void>((resolve) => {
            if (opts?.signal?.aborted) resolve()
            else {
              opts?.signal?.addEventListener('abort', () => resolve(), { once: true })
              pendingResolvers.push(resolve)
            }
          })
          currentGlobal -= 1
          currentByProvider[m.provider] -= 1
          const msg = makeAssistantMessage(m)
          emit({ type: 'text_delta', contentIndex: 0, delta: 'ok', partial: msg })
          emit({ type: 'done', reason: 'stop', message: msg })
          return msg
        }, opts),
      onEvent: () => undefined
    }

    const service = new ModelConnectivityService(host, {
      maxGlobalConcurrency: 4,
      maxPerProviderConcurrency: 2
    })

    // Seed an existing settled result for p1:m3 to verify cancellation restores prior state.
    const runInfo = service.startTest(models.map((m) => ({ providerId: m.provider, modelId: m.id })))
    await flushAsync()

    expect(maxGlobalSeen).toBeLessThanOrEqual(4)
    expect(maxByProvider.p1).toBeLessThanOrEqual(2)
    expect(maxByProvider.p2).toBeLessThanOrEqual(2)
    expect(service.getState().activeRun?.running).toBe(true)

    // Cancel active batch; queued/in-flight untouched items disappear (no prior settled result).
    service.cancelTest(runInfo.runId)
    await flushAsync()
    expect(service.getState().activeRun).toBeNull()
    expect(Object.keys(service.getState().results)).toHaveLength(0)

    // Complete a run, then clear only p1 and keep p2.
    service.startTest([
      { providerId: 'p1', modelId: 'm1' },
      { providerId: 'p2', modelId: 'm1' }
    ])
    await flushAsync()
    while (pendingResolvers.length > 0) pendingResolvers.shift()?.()
    await flushAsync()

    expect(service.getState().results['p1:m1']?.status).toBe('ok')
    expect(service.getState().results['p2:m1']?.status).toBe('ok')

    service.clearResults('p1')
    expect(service.getState().results['p1:m1']).toBeUndefined()
    expect(service.getState().results['p2:m1']?.status).toBe('ok')

    // Clearing a provider while a single probe is in-flight must not write back a stale result.
    service.startTest([{ providerId: 'p1', modelId: 'm2' }])
    await flushAsync()
    expect(service.getState().results['p1:m2']?.status).toBe('testing')
    service.clearResults('p1')
    expect(service.getState().results['p1:m2']).toBeUndefined()
    while (pendingResolvers.length > 0) pendingResolvers.shift()?.()
    await flushAsync()
    expect(service.getState().results['p1:m2']).toBeUndefined()
  })
})
