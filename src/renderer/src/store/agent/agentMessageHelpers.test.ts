import { describe, expect, it } from 'vitest'
import { AGENT_NO_AVAILABLE_MODEL_MESSAGE } from '../../../../shared/types/agentRuntime'
import type { AgentMessage, AgentProviderQuota, PiContentPart } from '../../types/agent'
import {
  clearSnapshotUsage,
  finalizeActiveAssistant,
  findActiveAssistantIndex,
  findLastAssistantIndex,
  getSelectedProviderModel,
  hasSelectableModel,
  isNoAvailableModelError,
  isQuotaEqual,
  isQuotaMapEqual,
  mergeMessageParts,
  normalizeWorkspaceKey,
  sanitizeSnapshotForSession,
  toQueuedImages,
  updateActiveAssistantMessage,
  updateLastAssistantMessage
} from './agentMessageHelpers'

function msg(role: AgentMessage['role'], id: string, status: AgentMessage['status'] = 'running'): AgentMessage {
  return { id, role, content: [], status, createdAt: 1, timestamp: 1 }
}

function makeQuota(overrides?: Partial<AgentProviderQuota>): AgentProviderQuota {
  return {
    providerId: 'openai',
    kind: 'subscription',
    fetchedAt: 100,
    windows: [{ id: '5h', name: '5h', usedPercent: 20 }],
    ...overrides
  }
}

describe('agentMessageHelpers', () => {
  it('checks model errors and selectable model state without full store state', () => {
    expect(isNoAvailableModelError(`err: ${AGENT_NO_AVAILABLE_MODEL_MESSAGE}`)).toBe(true)
    expect(isNoAvailableModelError('other')).toBe(false)
    expect(isNoAvailableModelError(undefined)).toBe(false)

    expect(hasSelectableModel({ sessionStatus: null, snapshot: null })).toBe(false)
    expect(
      hasSelectableModel({
        sessionStatus: { active: { providerId: 'openai', modelId: 'gpt-4o' } } as never,
        snapshot: null
      })
    ).toBe(true)

    const found = getSelectedProviderModel({
      activeProvider: 'openai',
      activeModel: 'gpt-4o',
      sessionStatus: null,
      snapshot: {
        active: { providerId: '', modelId: '' },
        providers: [
          {
            id: 'openai',
            models: [{ id: 'gpt-4o', name: 'GPT-4o' }]
          }
        ]
      } as never
    })
    expect(found?.id).toBe('gpt-4o')
  })

  it('distinguishes findActiveAssistantIndex vs findLastAssistantIndex boundaries', () => {
    const afterUser = [msg('assistant', 'a1'), msg('user', 'u1')]
    expect(findActiveAssistantIndex(afterUser)).toBe(-1)
    expect(findLastAssistantIndex(afterUser)).toBe(0)

    const afterSystem = [msg('assistant', 'a1'), msg('system', 's1')]
    expect(findActiveAssistantIndex(afterSystem)).toBe(-1)
    expect(findLastAssistantIndex(afterSystem)).toBe(-1)

    expect(updateLastAssistantMessage(afterUser, (m) => ({ ...m, status: 'complete' }))[0].status).toBe('complete')
    expect(updateActiveAssistantMessage(afterUser, (m) => ({ ...m, status: 'complete' }))[0].status).toBe('running')
  })

  it('finalizes active assistant with consistent timestamp and never overwrites previous turn on fallbackError', () => {
    const prevTurn = [msg('assistant', 'a1', 'complete'), msg('user', 'u2')]
    const unchanged = finalizeActiveAssistant(prevTurn, (m) => ({ ...m, status: 'error' }), undefined, () => 42)
    expect(unchanged).toBe(prevTurn)

    const appended = finalizeActiveAssistant(prevTurn, (m) => ({ ...m, status: 'error' }), 'boom', () => 12345)
    expect(appended).toHaveLength(3)
    expect(appended[0].status).toBe('complete')
    expect(appended[2]).toEqual({
      id: 'msg_a_12345',
      role: 'assistant',
      content: [],
      status: 'error',
      error: 'boom',
      createdAt: 12345,
      timestamp: 12345
    })
  })

  it('merges message parts keeping local tool-call state and orphan tool-calls missing from incoming', () => {
    const existing: PiContentPart[] = [
      { type: 'tool-call', toolCallId: 't1', toolName: 'bash', result: 'ok', isError: false, durationMs: 50 },
      { type: 'tool-call', toolCallId: 't2', toolName: 'image_gen' }
    ]
    const incoming: PiContentPart[] = [
      { type: 'text', text: 'working...' },
      { type: 'tool-call', toolCallId: 't1', toolName: 'bash' }
    ]
    const merged = mergeMessageParts(incoming, existing)
    expect(merged).toEqual([
      { type: 'text', text: 'working...' },
      { type: 'tool-call', toolCallId: 't1', toolName: 'bash', result: 'ok', isError: false, durationMs: 50 },
      { type: 'tool-call', toolCallId: 't2', toolName: 'image_gen' }
    ])
  })

  it('normalizes workspace keys, queued images, and snapshots', () => {
    expect(normalizeWorkspaceKey(null)).toBe('')
    expect(normalizeWorkspaceKey('D:\\Repo\\Sub\\')).toContain('repo/sub')

    expect(toQueuedImages(undefined)).toBeUndefined()
    expect(toQueuedImages([])).toBeUndefined()
    expect(
      toQueuedImages([
        { data: 'data:image/png;base64,AAA', mimeType: 'image/png' },
        { data: 'BBB', mimeType: 'image/jpeg' }
      ])
    ).toEqual([
      { dataUrl: 'data:image/png;base64,AAA', mimeType: 'image/png' },
      { dataUrl: 'data:image/jpeg;base64,BBB', mimeType: 'image/jpeg' }
    ])

    const snap = { context: { used: 10 }, stats: { tokens: 5 } } as never
    expect(clearSnapshotUsage(null)).toBeNull()
    expect(clearSnapshotUsage(snap)).toEqual({ context: null, stats: null })
    expect(sanitizeSnapshotForSession(snap, null)).toEqual({ context: null, stats: null })
    expect(sanitizeSnapshotForSession(snap, 'sess-1')).toBe(snap)
  })

  it('compares quota objects and quota maps deeply with reference short-circuit', () => {
    const q1 = makeQuota()
    const q2 = makeQuota()
    const q3 = makeQuota({ windows: [{ id: '5h', name: '5h', usedPercent: 55 }] })
    expect(isQuotaEqual(q1, q1)).toBe(true)
    expect(isQuotaEqual(q1, q2)).toBe(true)
    expect(isQuotaEqual(q1, q3)).toBe(false)
    expect(isQuotaEqual(q1, undefined)).toBe(false)

    const mapA = { openai: q1 }
    expect(isQuotaMapEqual(mapA, mapA)).toBe(true)
    expect(isQuotaMapEqual(mapA, { openai: q2 })).toBe(true)
    expect(isQuotaMapEqual(mapA, { openai: q3 })).toBe(false)
    expect(isQuotaMapEqual(mapA, {})).toBe(false)
  })
})
