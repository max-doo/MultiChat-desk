import { describe, expect, it } from 'vitest'
import type { AgentApprovalRequest } from '../../types/agent'
import {
  approvalSessionIdOf,
  matchesApprovalSettle,
  normalizeApprovalList,
  upsertApprovalRequest
} from './agentApprovalHelpers'

function approval(overrides: Partial<AgentApprovalRequest> & { parentSessionId?: string }): AgentApprovalRequest {
  return {
    requestId: 'r1',
    sessionId: 's1',
    toolCallId: 'tc1',
    toolName: 'bash',
    args: {},
    reason: 'check',
    ...overrides
  } as AgentApprovalRequest
}

describe('agentApprovalHelpers', () => {
  it('resolves ownership key preferring parentSessionId for worker approvals', () => {
    expect(approvalSessionIdOf(approval({ sessionId: 'child-1' }))).toBe('child-1')
    expect(approvalSessionIdOf(approval({ sessionId: 'child-1', parentSessionId: 'parent-1' }))).toBe('parent-1')
  })

  it('matches settle events by requestId, workerId, or owning sessionId', () => {
    const req = approval({
      requestId: 'r1',
      sessionId: 'worker-sess',
      workerId: 'w1',
      parentSessionId: 'parent-1'
    })
    expect(matchesApprovalSettle(req, { requestId: 'r1' })).toBe(true)
    expect(matchesApprovalSettle(req, { requestId: 'r2', workerId: 'w1' })).toBe(false)
    expect(matchesApprovalSettle(req, { workerId: 'w1' })).toBe(true)
    expect(matchesApprovalSettle(req, { sessionId: 'parent-1' })).toBe(true)
    expect(matchesApprovalSettle(req, { sessionId: 'worker-sess' })).toBe(false)
    expect(matchesApprovalSettle(req, {})).toBe(false)
  })

  it('deduplicates by requestId (last wins, dropping empty requestId) and sorts ascending by createdAt', () => {
    const list = normalizeApprovalList([
      approval({ requestId: 'r-late', createdAt: 300, reason: 'late' }),
      approval({ requestId: '', createdAt: 100, reason: 'drop' }),
      approval({ requestId: 'r-early', createdAt: 100, reason: 'old' }),
      approval({ requestId: 'r-undef', createdAt: undefined, reason: 'zero' }),
      approval({ requestId: 'r-early', createdAt: 100, reason: 'new', modelExplanation: 'explained' })
    ])
    expect(list.map((r) => r.requestId)).toEqual(['r-undef', 'r-early', 'r-late'])
    expect(list[1]).toMatchObject({ reason: 'new', modelExplanation: 'explained' })
  })

  it('upserts requests in place without mutating source array', () => {
    const initial = [approval({ requestId: 'r1', reason: 'init' })]
    const added = upsertApprovalRequest(initial, approval({ requestId: 'r2', reason: 'second' }))
    expect(initial).toHaveLength(1)
    expect(added.map((r) => r.requestId)).toEqual(['r1', 'r2'])

    const updated = upsertApprovalRequest(
      added,
      approval({ requestId: 'r1', reason: 'init', modelExplanation: 'async fill' })
    )
    expect(updated[0].modelExplanation).toBe('async fill')
    expect(added[0].modelExplanation).toBeUndefined()
  })
})
