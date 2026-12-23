import type { AgentApprovalNarration } from '../../shared/types/agentRuntime'
import type { WorkerMeta } from '../../shared/types/subagent'

export interface FileData {
  filePath: string
  fileName: string
  mimeType: string
  size: number
  mtimeMs?: number
}

export interface GetFileInfoResult {
  success: boolean
  data?: FileData
  error?: string
}

export interface AgentApprovalRequestWire {
  requestId: string
  sessionId: string
  toolCallId: string
  toolName: string
  args: Record<string, unknown>
  reason: string
  createdAt?: number
  narration?: AgentApprovalNarration
  /** 审批模型"不确定转人工"时撰写的影响解释（用户-facing）。 */
  modelExplanation?: string
  workerId?: string
  workerSessionId?: string
  workerMeta?: WorkerMeta
}

export interface AgentApprovalSettledWire {
  requestId?: string
  sessionId?: string
  workerId?: string
  reason: 'resolved' | 'timeout' | 'cancelled'
}
