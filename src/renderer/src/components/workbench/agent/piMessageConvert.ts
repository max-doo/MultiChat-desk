/**
 * pi 原始消息（JSONL transcript / IPC 传输形态）→ 渲染层 AgentMessage 的归一化。
 *
 * 单一权威实现：agentSessionStore 的会话恢复管线与 WorkerTranscriptDrawer 的
 * worker transcript 装配共用本模块，避免两处各自实现导致的渲染口径漂移
 * （toolResult 注入、stopReason→status 还原、turn 耗时回填都是易错细节）。
 */
import type { AgentMessage, PiContentPart } from '../../../types/agent'

export interface PiRawPart {
  type: string
  text?: string
  thinking?: string
  data?: string
  mimeType?: string
  id?: string
  name?: string
  arguments?: Record<string, unknown> | string
  args?: Record<string, unknown> | string
  result?: unknown
  isError?: boolean
}

export interface PiRawMessage {
  id?: string
  role?: string
  content?: string | PiRawPart[]
  timestamp?: number
  durationMs?: number
  /** pi AssistantMessage 终止原因：stop/length/toolUse/error/aborted 等 */
  stopReason?: string
  /** stopReason 为 error 时的失败描述（如 ECONNREFUSED） */
  errorMessage?: string
  /** 产出该消息的供应商与模型标识 */
  provider?: string
  model?: string
  /** toolResult 角色消息的关联 id 与结构 */
  toolCallId?: string
  details?: unknown
  /** toolResult 角色消息的失败标记（归一为 result.isError） */
  isError?: boolean
  summary?: string
  tokensBefore?: number
}

/** 连接类错误提炼为可读提示，其余原样展示。 */
export function describeAgentError(errorMessage?: string): string {
  if (!errorMessage) return '请求失败，请检查供应商连接后重试'
  if (/ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ECONNRESET|fetch failed|Connection error/i.test(errorMessage)) {
    const detail = errorMessage.replace(/^Connection error\.?:\s*/i, '')
    return `无法连接到供应商服务（${detail}），请检查供应商配置或网络后重试`
  }
  // 多行错误（如 pi 的 No API key 提示附带的 /login 用法指引与文档链接）只保留首行，
  // 完整细节在磁盘 transcript；单行 HTTP 错误体不受影响。
  const firstLine = errorMessage.split('\n', 1)[0].trim()
  return firstLine || errorMessage
}

const QUOTA_OR_RATE_LIMIT_RE =
  /429|rate.?limit|too many requests|quota|insufficient_quota|out of budget|billing|limit reached|available balance|overloaded|model is at capacity|resourceexhausted|"code"\s*:\s*"?1308(?![0-9])|限流|额度|配额|余额不足|次数已用完|请求过于频繁/i

/** 判断错误文本是否属于限流或额度耗尽类错误，用于错误卡内引导切换模型。 */
export function isQuotaOrRateLimitError(errorText?: string): boolean {
  if (!errorText) return false
  return QUOTA_OR_RATE_LIMIT_RE.test(errorText)
}

export function convertPiContentParts(rawContent?: string | PiRawPart[]): PiContentPart[] {
  if (!rawContent) return []
  if (typeof rawContent === 'string') {
    return [{ type: 'text', text: rawContent }]
  }
  const parts: PiContentPart[] = []
  for (const p of rawContent) {
    if (p.type === 'text' && typeof p.text === 'string') {
      parts.push({ type: 'text', text: p.text })
    } else if (p.type === 'thinking' && typeof p.thinking === 'string') {
      parts.push({ type: 'reasoning', reasoning: p.thinking })
    } else if (p.type === 'toolCall' || p.type === 'tool-call') {
      parts.push({
        type: 'tool-call',
        toolCallId: p.id || '',
        toolName: p.name || '',
        args: p.arguments || p.args || {}
      })
    } else if (p.type === 'image' && typeof p.data === 'string') {
      // 会话恢复时 pi 存的 data 是纯 base64；本地新发送的是 dataUrl。
      // 统一为 dataUrl 供 <img src> 使用。
      const mime = p.mimeType || 'image/png'
      const data = p.data.startsWith('data:') ? p.data : `data:${mime};base64,${p.data}`
      parts.push({ type: 'image', data, mimeType: mime })
    }
  }
  return parts
}

/** 消息内是否还有未出结果（也未报错）的 tool-call。 */
export function hasUnresolvedToolCalls(content: PiContentPart[]): boolean {
  return content.some((p) => p.type === 'tool-call' && p.result === undefined && !p.isError)
}

/**
 * pi 原始消息数组 → AgentMessage 渲染序列。
 *
 * - toolResult/tool 角色消息不进入渲染序列，其 result 先收集后注入匹配 tool-call；
 * - custom 注入消息（workbench_context 等）被过滤；
 * - stopReason 还原为 status：error/aborted 保留失败/中止语义，重载后失败轮次
 *   与成功轮次可区分；
 * - `backendRunning` 时含未决 tool-call 的 assistant 还原为 running（HMR/切换
 *   恢复长任务 mid-flight 场景）；
 * - 每轮最后一条 assistant 回填「query → 该轮结束」总耗时。
 *
 * 与 agentSessionStore.resumeSession 内联管线保持同一实现（本函数即其抽取版）。
 */
export function convertPiMessages(rawMessages: PiRawMessage[], backendRunning: boolean): AgentMessage[] {
  const restoredMessages: AgentMessage[] = []

  // 1. 建立 toolCallId -> result 映射表
  const toolResultsMap = new Map<string, unknown>()
  for (const m of rawMessages) {
    const mRole = String(m.role || '').toLowerCase()
    if (mRole === 'toolresult' || mRole === 'tool') {
      const tcId = m.toolCallId
      if (tcId) {
        // 归一为 tool_execution_end 事件里 result 的形状（{content, details, isError}），
        // 否则恢复出来的会话里 extractToolResultText 无法区分空结果与结构缺失。
        toolResultsMap.set(tcId, {
          content: m.content,
          ...(m.details !== undefined ? { details: m.details } : {}),
          isError: Boolean(m.isError)
        })
      }
    }
  }

  // 2. 恢复 user/assistant 与压缩边界提示，并将 toolResult 注入对应 tool-call
  for (let i = 0; i < rawMessages.length; i++) {
    const m = rawMessages[i]
    const mRole = String(m.role || '').toLowerCase()
    if (mRole === 'compactionsummary') {
      const compactionTimestamp = typeof m.timestamp === 'number' ? m.timestamp : undefined
      const compactionTokensBefore = typeof m.tokensBefore === 'number' ? m.tokensBefore : undefined
      const stableSuffix =
        compactionTimestamp !== undefined && compactionTokensBefore !== undefined
          ? `${compactionTimestamp}_${compactionTokensBefore}`
          : `${compactionTimestamp ?? 'unknown'}_${i}`
      restoredMessages.push({
        id: m.id || `msg_sys_compaction_${stableSuffix}`,
        role: 'system',
        systemKind: 'compaction',
        content: [],
        status: 'complete',
        createdAt: compactionTimestamp ?? Date.now(),
        timestamp: compactionTimestamp
      })
      continue
    }
    // 阻断 toolResult 与内部 custom 注入消息（如 workbench_context）流出到渲染列表
    if (mRole !== 'user' && mRole !== 'assistant') {
      continue
    }

    const role = (m.role || 'assistant') as AgentMessage['role']
    const parts = convertPiContentParts(m.content)

    // 注入匹配的 toolResult
    const enrichedParts = parts.map((p) => {
      if (p.type === 'tool-call' && p.toolCallId && toolResultsMap.has(p.toolCallId)) {
        return {
          ...p,
          result: p.result ?? toolResultsMap.get(p.toolCallId)
        }
      }
      return p
    })

    // 落盘的 stopReason 必须还原到 status：错误消息重载后若标 complete，
    // 用户回看历史时失败轮次与成功轮次无法区分（内容为空且无错误提示）。
    const restoredStatus: AgentMessage['status'] =
      role === 'assistant' && m.stopReason === 'error'
        ? 'error'
        : role === 'assistant' && m.stopReason === 'aborted'
          ? 'aborted'
          : backendRunning && role === 'assistant' && hasUnresolvedToolCalls(enrichedParts)
            ? 'running'
            : 'complete'

    restoredMessages.push({
      id: m.id || `msg_restored_${i}`,
      role,
      content: enrichedParts,
      status: restoredStatus,
      ...(restoredStatus === 'error'
        ? { error: describeAgentError(m.errorMessage) }
        : {}),
      ...(m.provider ? { provider: m.provider } : {}),
      ...(m.model ? { model: m.model } : {}),
      createdAt: m.timestamp ?? Date.now(),
      timestamp: m.timestamp,
      durationMs: m.durationMs
    })
  }

  // 给每轮最后一条 assistant 消息补上「query → 该轮结束」的耗时：
  // 最近一条 user.timestamp → 该 assistant.timestamp + durationMs
  for (let i = restoredMessages.length - 1; i >= 0; i--) {
    const msg = restoredMessages[i]
    if (msg.role !== 'assistant') continue
    const next = restoredMessages[i + 1]
    if (next && (next.role === 'assistant' || next.role === 'system')) continue
    if (msg.timestamp === undefined || msg.durationMs === undefined) continue
    let userTs: number | undefined
    for (let j = i - 1; j >= 0; j--) {
      if (restoredMessages[j].role === 'system') break
      if (restoredMessages[j].role === 'user' && restoredMessages[j].timestamp) {
        userTs = restoredMessages[j].timestamp
        break
      }
    }
    if (userTs !== undefined) {
      msg.turnDurationMs = msg.timestamp + msg.durationMs - userTs
    }
  }

  return restoredMessages
}
