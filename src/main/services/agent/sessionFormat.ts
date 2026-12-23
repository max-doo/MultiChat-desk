export interface SessionListItem {
  id: string
  title: string
  name?: string
  createdAt: number
  updatedAt: number
  cwd?: string
  model?: string
  /** 用户手动置顶到历史列表顶部；与运行时会话 pin 无关。 */
  pinned?: boolean
  isRunning?: boolean
  pendingApprovalCount?: number
  parentSessionId?: string
  parentSessionTitle?: string
  firstBranchMessage?: string
}

export const FORK_ORIGIN_CUSTOM_TYPE = 'multichat:fork_origin'
export const USER_RAW_INPUT_CUSTOM_TYPE = 'multichat:user_raw_input'
export const WORKER_ORIGIN_CUSTOM_TYPE = 'multichat:worker_origin'

const SKILL_BLOCK_HEAD_RE =
  /^<skill name="([^"\r\n]+)" location="([^"\r\n]+)">\r?\nReferences are relative to [^\r\n]*\r?\n\r?\n/

/**
 * Collapse leading pi-expanded `<skill name="..." location="...">...</skill>`
 * blocks back into `/skill:name` tokens so rewound/resumed user messages never
 * expose raw SKILL.md bodies to the user or composer.
 */
export function collapseExpandedSkillBlocks(text: string): string {
  if (!text.startsWith('<skill name="')) return text
  const skillTokens: string[] = []
  let cursor = 0

  while (cursor < text.length) {
    const slice = text.slice(cursor)
    const headMatch = slice.match(SKILL_BLOCK_HEAD_RE)
    if (!headMatch) break

    const bodyStart = cursor + headMatch[0].length
    const closePattern = /\r?\n<\/skill>(?=\r?\n\r?\n|$)/g
    closePattern.lastIndex = bodyStart
    const closeMatch = closePattern.exec(text)
    if (!closeMatch) break

    skillTokens.push(`/skill:${headMatch[1]}`)
    cursor = closeMatch.index + closeMatch[0].length

    const sepMatch = text.slice(cursor).match(/^\r?\n\r?\n/)
    if (sepMatch) {
      cursor += sepMatch[0].length
    } else {
      break
    }
  }

  if (skillTokens.length === 0) return text
  const rest = text.slice(cursor)
  const prefix = skillTokens.join(' ')
  return rest ? `${prefix} ${rest}` : prefix
}

export interface UserRawInputCustomData {
  entryId?: string
  rawText?: string
}

export interface ForkOriginCustomData {
  parentSessionId?: string
  parentSessionTitle?: string
  forkAfterEntryId?: string
  forkedAt?: number
}

/**
 * Worker（子 Agent）会话的身份标记条目，由 SubagentService 装配子会话后
 * 经 sessionManager.appendCustomEntry 写入（复用 fork 的非上下文自定义条目先例）。
 * 不写 pi header.parentSession——该字段是 fork 血统，worker 借用会让
 * HistoryDrawer 的过滤与 fork 展示互伤（见 docs/agent/agent-subagent-dev-plan.md 5.4）。
 */
export interface WorkerOriginCustomData {
  workerId?: string
  parentSessionId?: string
  workerType?: string
  description?: string
}
