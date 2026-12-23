import type { AgentApprovalRequest, AgentApprovalSettledEvent } from '../../types/agent'

/** 规范化审批归属会话键：Worker 审批带 parentSessionId 时归入父会话，否则取 sessionId。 */
export function approvalSessionIdOf(req: AgentApprovalRequest): string {
  return (req as unknown as { parentSessionId?: string }).parentSessionId ?? req.sessionId
}

export function matchesApprovalSettle(
  r: AgentApprovalRequest,
  event: Pick<AgentApprovalSettledEvent, 'requestId' | 'sessionId' | 'workerId'>
): boolean {
  if (event.requestId) return r.requestId === event.requestId
  if (event.workerId) return r.workerId === event.workerId
  if (event.sessionId) return approvalSessionIdOf(r) === event.sessionId
  return false
}

export function normalizeApprovalList(requests: AgentApprovalRequest[]): AgentApprovalRequest[] {
  const dedup = new Map<string, AgentApprovalRequest>()
  for (const r of requests) {
    if (r?.requestId) dedup.set(r.requestId, r)
  }
  return [...dedup.values()].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
}

export function upsertApprovalRequest(
  requests: AgentApprovalRequest[],
  request: AgentApprovalRequest
): AgentApprovalRequest[] {
  const index = requests.findIndex((item) => item.requestId === request.requestId)
  if (index < 0) return [...requests, request]
  const next = requests.slice()
  next[index] = request
  return next
}
