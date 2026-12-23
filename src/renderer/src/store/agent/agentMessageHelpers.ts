import { AGENT_NO_AVAILABLE_MODEL_MESSAGE } from '../../../../shared/types/agentRuntime'
import { findProviderModel } from '../../components/workbench/agent/agentModelCapabilityUtils'
import { normalizePath } from '../../components/workbench/agent/filePathUtils'
import type {
  AgentMessage,
  AgentProviderModel,
  AgentProviderQuota,
  AgentQueuedMessageImage,
  AgentRuntimeSnapshot,
  AgentSessionStatus,
  PiContentPart
} from '../../types/agent'

/** 零反向引用 AgentSessionState 的最小模型选择状态结构。 */
export interface SelectableModelState {
  sessionStatus: AgentSessionStatus | null
  snapshot: AgentRuntimeSnapshot | null
}

export interface SelectedProviderModelState extends SelectableModelState {
  activeModel: string
  activeProvider: string
}

export function isNoAvailableModelError(error: string | undefined): boolean {
  return Boolean(error?.includes(AGENT_NO_AVAILABLE_MODEL_MESSAGE))
}

export function hasSelectableModel(state: SelectableModelState): boolean {
  const active = state.sessionStatus?.active ?? state.snapshot?.active
  return Boolean(active?.providerId && active.modelId)
}

export function getSelectedProviderModel(
  state: SelectedProviderModelState
): AgentProviderModel | undefined {
  const providerId =
    state.activeProvider ||
    state.sessionStatus?.active.providerId ||
    state.snapshot?.active.providerId
  const modelId =
    state.activeModel || state.sessionStatus?.active.modelId || state.snapshot?.active.modelId
  return findProviderModel(state.snapshot?.providers ?? [], providerId, modelId)
}

export function findLastAssistantIndex(messages: AgentMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const role = messages[i].role
    if (role === 'assistant') return i
    // 压缩提示是会话内不可跨越的回合边界：压缩线之前的 assistant 属于已被压缩的历史段。
    if (role === 'system') return -1
  }
  return -1
}

/**
 * 严格定位：只认「当前回合」的 assistant，user 与 system 都是硬边界。
 */
export function findActiveAssistantIndex(messages: AgentMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const role = messages[i].role
    if (role === 'assistant') return i
    if (role === 'user' || role === 'system') return -1
  }
  return -1
}

export function updateLastAssistantMessage(
  messages: AgentMessage[],
  updater: (message: AgentMessage) => AgentMessage
): AgentMessage[] {
  const idx = findLastAssistantIndex(messages)
  if (idx < 0) return messages
  const next = [...messages]
  next[idx] = updater(next[idx])
  return next
}

export function updateActiveAssistantMessage(
  messages: AgentMessage[],
  updater: (message: AgentMessage) => AgentMessage
): AgentMessage[] {
  const idx = findActiveAssistantIndex(messages)
  if (idx < 0) return messages
  const next = [...messages]
  next[idx] = updater(next[idx])
  return next
}

/**
 * 收尾路径统一入口：只在当前回合的 assistant 上落状态；
 * 当前回合尚无 assistant 且有明确错误时补一条错误消息，并保证三处时间戳一致。
 */
export function finalizeActiveAssistant(
  messages: AgentMessage[],
  updater: (message: AgentMessage) => AgentMessage,
  fallbackError?: string,
  now: () => number = Date.now
): AgentMessage[] {
  const idx = findActiveAssistantIndex(messages)
  if (idx >= 0) {
    const next = [...messages]
    next[idx] = updater(next[idx])
    return next
  }
  if (!fallbackError) return messages
  const ts = now()
  return [
    ...messages,
    {
      id: `msg_a_${ts}`,
      role: 'assistant',
      content: [],
      status: 'error',
      error: fallbackError,
      createdAt: ts,
      timestamp: ts
    }
  ]
}

export function normalizeWorkspaceKey(p?: string | null): string {
  return p ? normalizePath(p) : ''
}

export function isQuotaEqual(
  a: AgentProviderQuota | undefined,
  b: AgentProviderQuota | undefined
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (
    a.providerId !== b.providerId ||
    a.kind !== b.kind ||
    a.plan !== b.plan ||
    a.account !== b.account ||
    a.balanceText !== b.balanceText ||
    a.fetchedAt !== b.fetchedAt ||
    a.error !== b.error ||
    a.stale !== b.stale ||
    a.sourceLabel !== b.sourceLabel ||
    a.windows.length !== b.windows.length
  ) {
    return false
  }
  for (let i = 0; i < a.windows.length; i += 1) {
    const wa = a.windows[i]
    const wb = b.windows[i]
    if (
      wa.id !== wb.id ||
      wa.name !== wb.name ||
      wa.usedPercent !== wb.usedPercent ||
      wa.remainingPercent !== wb.remainingPercent ||
      wa.unlimited !== wb.unlimited ||
      wa.amount !== wb.amount ||
      wa.limit !== wb.limit ||
      wa.unit !== wb.unit ||
      wa.resetsAt !== wb.resetsAt ||
      wa.text !== wb.text
    ) {
      return false
    }
  }
  return true
}

export function isQuotaMapEqual(
  a: Record<string, AgentProviderQuota>,
  b: Record<string, AgentProviderQuota>
): boolean {
  if (a === b) return true
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const k of keysA) {
    if (!isQuotaEqual(a[k], b[k])) return false
  }
  return true
}

export function clearSnapshotUsage(
  snapshot: AgentRuntimeSnapshot | null
): AgentRuntimeSnapshot | null {
  return snapshot ? { ...snapshot, context: null, stats: null } : null
}

export function toQueuedImages(
  imgs?: Array<{ data: string; mimeType: string }>
): AgentQueuedMessageImage[] | undefined {
  if (!imgs || imgs.length === 0) return undefined
  return imgs.map((img) => ({
    dataUrl: img.data.startsWith('data:') ? img.data : `data:${img.mimeType};base64,${img.data}`,
    mimeType: img.mimeType
  }))
}

export function sanitizeSnapshotForSession(
  snapshot: AgentRuntimeSnapshot,
  currentSessionId: string | null
): AgentRuntimeSnapshot {
  return currentSessionId === null ? { ...snapshot, context: null, stats: null } : snapshot
}

/**
 * 用 incoming 替换当前消息 parts，保留本地已有 tool-call 运行信息与 incoming 缺失的 tool-call。
 */
export function mergeMessageParts(
  incoming: PiContentPart[],
  existing: PiContentPart[]
): PiContentPart[] {
  const existingTools = new Map<string, PiContentPart>()
  for (const p of existing) {
    if (p.type === 'tool-call' && p.toolCallId) {
      existingTools.set(p.toolCallId, p)
    }
  }
  const merged = incoming.map((p) => {
    if (p.type === 'tool-call' && p.toolCallId && existingTools.has(p.toolCallId)) {
      const prev = existingTools.get(p.toolCallId)!
      existingTools.delete(p.toolCallId)
      return {
        ...p,
        result: prev.result ?? p.result,
        isError: prev.isError ?? p.isError,
        durationMs: prev.durationMs ?? p.durationMs
      }
    }
    return p
  })
  for (const orphan of existingTools.values()) {
    merged.push(orphan)
  }
  return merged
}
