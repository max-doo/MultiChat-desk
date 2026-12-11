import type { AgentMessage, PiContentPart } from '../../../types/agent'

export { normalizePath } from './filePathUtils'

export function baseName(p: string): string {
  const parts = p.replace(/[/\\]+$/, '').split(/[/\\]/)
  return parts[parts.length - 1] || p
}

export function formatMessageTime(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const sameDay = date.toDateString() === now.toDateString()
  if (sameDay) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  }
  return date.toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/**
 * 会话历史列表的阶梯式时间显示（参照 git 相对时间风格）：
 * 今天只显示时分，昨天/一周内补相对标签，一年内只显示日期，更早显示完整日期加时间。
 */
export function formatHistoryTime(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const timePart = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const dayDiff = Math.round((dayStart(now) - dayStart(date)) / 86400000)
  if (dayDiff <= 0) return timePart
  if (dayDiff === 1) return `昨天 ${timePart}`
  if (dayDiff < 7) {
    const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'short' }).format(date)
    return `${weekday} ${timePart}`
  }
  if (date.getFullYear() === now.getFullYear()) {
    return new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' }).format(date)
  }
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date)
}

export function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return ''
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`
  const totalSeconds = durationMs / 1000
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = Math.round(totalSeconds % 60)
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
}

export type GroupedBlock =
  | { type: 'reasoning'; reasoning: string; isRunning: boolean; part: PiContentPart }
  | { type: 'text'; text: string; part: PiContentPart }
  | { type: 'tool-group'; parts: PiContentPart[]; isRunning: boolean }

export function groupContentParts(parts: PiContentPart[], isMsgRunning: boolean): GroupedBlock[] {
  const blocks: GroupedBlock[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part.type === 'reasoning') {
      blocks.push({
        type: 'reasoning',
        reasoning: part.reasoning || '',
        isRunning: isMsgRunning && i === parts.length - 1,
        part
      })
    } else if (part.type === 'text') {
      if (part.text?.trim()) {
        blocks.push({
          type: 'text',
          text: part.text,
          part
        })
      }
    } else if (part.type === 'tool-call') {
      const last = blocks[blocks.length - 1]
      const isPartRunning = isMsgRunning && part.result === undefined && !part.isError
      if (last && last.type === 'tool-group') {
        last.parts.push(part)
        last.isRunning = last.isRunning || isPartRunning
      } else {
        blocks.push({
          type: 'tool-group',
          parts: [part],
          isRunning: isPartRunning
        })
      }
    }
  }
  return blocks
}

// 把消息流分组成"工作段"：一个 user query 后面连续的 assistant 全合并成
// 一个 work-group——组内所有 reasoning/tool-call/中间过渡 text 都折叠进
// "思考中/已完成"，只有组内最后一个非空 text 外显为 final answer。
export type PrecomputedRenderItem =
  | {
      kind: 'user'
      msg: AgentMessage
      isLastUserMessage: boolean
    }
  | {
      kind: 'system'
      msg: AgentMessage
    }
  | {
      kind: 'work'
      msgs: AgentMessage[]
      hasText: boolean
      firstMsgId: string
      hasRunningMsg: boolean
      isLatestGroup: boolean
      isTurnFinal: boolean
      isLastTurnFinal: boolean
      messageTurnIndex: number
    }

export function computeRenderItems(messages: AgentMessage[]): PrecomputedRenderItem[] {
  let lastUserIdx = -1
  let lastAssistantIdx = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const role = messages[i].role
    if (lastUserIdx === -1 && role === 'user') lastUserIdx = i
    if (lastAssistantIdx === -1 && role === 'assistant') lastAssistantIdx = i
    if (lastUserIdx !== -1 && lastAssistantIdx !== -1) break
  }

  const items: PrecomputedRenderItem[] = []
  let userCount = 0
  const nextSemanticRoles: Array<'user' | 'assistant' | undefined> = new Array(messages.length)
  let nextSemanticRole: 'user' | 'assistant' | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    nextSemanticRoles[i] = nextSemanticRole
    const role = messages[i].role
    if (role === 'user' || role === 'assistant') nextSemanticRole = role
  }
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]
    if (m.role === 'system') {
      items.push({ kind: 'system', msg: m })
      continue
    }
    if (m.role !== 'user' && m.role !== 'assistant') continue
    if (m.role === 'user') {
      userCount++
      items.push({
        kind: 'user',
        msg: m,
        isLastUserMessage: i === lastUserIdx
      })
      continue
    }
    const hasMsgText = m.content.some((c) => c.type === 'text' && Boolean(c.text?.trim()))
    const last = items[items.length - 1]
    const nextRole = nextSemanticRoles[i]
    const isTurnFinal = !nextRole || nextRole === 'user'
    const isLastTurnFinal = isTurnFinal && i >= lastAssistantIdx
    const isLatestGroup = i === lastAssistantIdx
    if (last && last.kind === 'work') {
      last.msgs.push(m)
      if (hasMsgText) last.hasText = true
      if (m.status === 'running') last.hasRunningMsg = true
      last.isLatestGroup = isLatestGroup
      last.isTurnFinal = isTurnFinal
      last.isLastTurnFinal = isLastTurnFinal
    } else {
      items.push({
        kind: 'work',
        msgs: [m],
        hasText: hasMsgText,
        firstMsgId: m.id,
        hasRunningMsg: m.status === 'running',
        isLatestGroup,
        isTurnFinal,
        isLastTurnFinal,
        messageTurnIndex: userCount
      })
    }
  }
  return items
}

// 折叠区标题的动态动作描述：跟随当前进行中的 part
// （正在读 xxx / 正在编辑 xxx / 正在运行 xxx / 正在搜 xxx / 正在思考…）。
export function describeActivity(part: PiContentPart): string {
  if (part.type === 'reasoning') return '正在思考…'
  const name = (part.toolName || '').toLowerCase()
  const args = typeof part.args === 'object' && part.args !== null ? part.args : {}
  const rawPath = (args as { path?: string; filePath?: string; file_path?: string }).path
    || (args as { filePath?: string }).filePath
    || (args as { file_path?: string }).file_path
    || ''
  const fileName = rawPath ? rawPath.split(/[/\\]/).pop() || rawPath : ''
  const command = typeof part.args === 'string'
    ? part.args
    : ((args as { command?: string; cmd?: string }).command || (args as { cmd?: string }).cmd || '')
  const inline = (args as { query?: string; prompt?: string; pattern?: string; url?: string }).query
    || (args as { prompt?: string }).prompt
    || (args as { pattern?: string }).pattern
    || (args as { url?: string }).url
    || ''

  if (name === 'read' || name === 'read_file') return fileName ? `正在读取 ${fileName}` : '正在读取文件'
  if (['edit', 'write', 'edit_file', 'str_replace', 'multi_edit', 'apply_patch'].includes(name)) {
    return fileName ? `正在编辑 ${fileName}` : '正在编辑文件'
  }
  if (['bash', 'powershell', 'cmd', 'terminal', 'shell'].includes(name)) {
    return command ? `正在运行 ${command}` : '正在运行命令'
  }
  if (name === 'web_search') return inline ? `正在搜索 ${inline}` : '正在联网搜索'
  if (name === 'web_fetch') return inline ? `正在抓取网页 ${inline}` : '正在抓取网页'
  if (name === 'grep' || name === 'find') return inline ? `正在查找 ${inline}` : '正在查找'
  if (name === 'ls') return fileName ? `正在列出 ${fileName}` : '正在列出目录'
  if (name === 'image_gen') return inline ? `正在生成图片 ${inline}` : '正在生成图片'
  return name ? `正在调用 ${name}` : '正在调用工具'
}
