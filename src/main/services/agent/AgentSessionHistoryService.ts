import { createReadStream, existsSync } from 'fs'
import { mkdir, open, readFile, readdir, stat } from 'fs/promises'
import { join, resolve } from 'path'
import { createInterface } from 'readline'
import type { AgentForkOrigin } from '../../../shared/types/agentRuntime'
import {
  FORK_ORIGIN_CUSTOM_TYPE,
  USER_RAW_INPUT_CUSTOM_TYPE,
  WORKER_ORIGIN_CUSTOM_TYPE,
  collapseExpandedSkillBlocks,
  type ForkOriginCustomData,
  type SessionListItem,
  type UserRawInputCustomData
} from './sessionFormat'

const SESSION_HEADER_PEEK_BYTES = 8192

export interface DiskSessionMeta {
  id: string
  filePath: string
  cwd: string
  name?: string
  firstMessage: string
  parentSessionPath?: string
  forkParentId?: string
  forkParentTitle?: string
  /** 该磁盘会话是子 Agent（Worker）的内部会话：命中时从用户会话列表过滤。 */
  isWorker?: boolean
  firstBranchMessage?: string
  messageCount: number
  createdAt: number
  updatedAt: number
  model?: string
}

interface SessionMetaCacheEntry {
  size: number
  mtimeMs: number
  meta: DiskSessionMeta | null
}

export interface HistorySessionEntryLike {
  id: string
  type: string
  customType?: string
  data?: unknown
  message?: {
    role?: string
    content?: unknown
  }
}

export interface HistorySessionManagerLike {
  getSessionName(): string | undefined
  getSessionFile(): string | undefined
  getHeader(): { parentSession?: string } | null | undefined
  getBranch(): HistorySessionEntryLike[]
  getEntries(): HistorySessionEntryLike[]
  buildContextEntries(): HistorySessionEntryLike[]
  appendSessionInfo(name: string): void
}

export interface HistoryActiveSessionHandle {
  session: {
    sessionManager: HistorySessionManagerLike
    agent: {
      state: {
        messages?: readonly unknown[]
      }
    }
    setSessionName(name: string): void
  }
  cwd: string
  modelId: string
  createdAt: number
  updatedAt: number
  title?: string
  isRunning?: boolean
  rawUserInputByEntryId?: Map<string, string>
}

export interface AgentSessionHistoryServiceDeps {
  sessionsDir: string
  getPi: () => Promise<{
    SessionManager: {
      open(filePath: string, sessionsDir: string): HistorySessionManagerLike
    }
  }>
  getActiveSession: (sessionId: string) => HistoryActiveSessionHandle | undefined
  listActiveSessions: () => Iterable<[string, HistoryActiveSessionHandle]>
  getWorkerSessionsHidden: () => boolean
  /** 必须返回待审批数量（不可简化为 boolean），否则丢失并行审批计数。 */
  getPendingApprovalCount: (sessionId: string) => number
  readHistoryPinnedSessionIds: () => Set<string>
  readNextMessageModel: (sessionId: string) => { modelId: string } | null | undefined
  extractUserText: (content: unknown) => string
  loadRawUserInputsFromSession: (sessionManager: HistorySessionManagerLike) => Map<string, string>
}

/**
 * 会话历史扫描、缓存、导出、重命名、fork/worker 溯源服务。
 * 零 Electron 静态依赖，支持在 Node Vitest 下使用真实临时 JSONL 目录直接测试。
 */
export class AgentSessionHistoryService {
  private sessionMetaCache = new Map<string, SessionMetaCacheEntry>()
  private sessionFilePathCache = new Map<string, string>()

  constructor(private readonly deps: AgentSessionHistoryServiceDeps) {}

  /** 失效指定会话或文件路径的元数据缓存；仅传 sessionId 时联动清理对应 meta 缓存。 */
  public invalidateSessionCache(target: { sessionId?: string; filePath?: string }): void {
    if (target.sessionId) {
      const cachedPath = this.sessionFilePathCache.get(target.sessionId)
      if (cachedPath) {
        this.sessionMetaCache.delete(cachedPath)
      }
      this.sessionFilePathCache.delete(target.sessionId)
    }
    if (target.filePath) {
      this.sessionMetaCache.delete(target.filePath)
    }
  }

  public clearCaches(): void {
    this.sessionMetaCache.clear()
    this.sessionFilePathCache.clear()
  }

  /**
   * 从分支消息序列中生成"复制对话"用的精简文本：每个用户回合只保留
   * 用户 query 与该回合内最后一个带非空文本的 assistant 消息。
   */
  public buildExportTranscript(
    title: string,
    entries: Array<{ id?: string; type?: string; message?: { role?: string; content?: unknown } }>,
    rawInputs?: Map<string, string>
  ): string {
    const extractText = (content: unknown): string => {
      if (typeof content === 'string') return content.trim()
      if (!Array.isArray(content)) return ''
      return content
        .filter(
          (part): part is { type: 'text'; text: string } =>
            !!part && typeof part === 'object' && (part as { type?: string }).type === 'text'
        )
        .map((part) => part.text)
        .join('')
        .trim()
    }

    interface Turn {
      query: string
      answer: string
    }
    const turns: Turn[] = []
    let current: Turn | null = null
    for (const entry of entries) {
      if (entry.type !== 'message') continue
      const role = entry.message?.role
      if (role === 'user') {
        const recorded = entry.id ? rawInputs?.get(entry.id) : undefined
        const query = recorded ?? collapseExpandedSkillBlocks(extractText(entry.message?.content))
        if (!query) continue
        current = { query, answer: '' }
        turns.push(current)
      } else if (role === 'assistant' && current) {
        const text = extractText(entry.message?.content)
        // 同一回合内后面的非空文本覆盖前面的：最后一段才是 final answer。
        if (text) current.answer = text
      }
    }

    const parts: string[] = [`<conversation title="${title || '新对话'}">`]
    for (const turn of turns) {
      parts.push(`<user_query>\n${turn.query}\n</user_query>`)
      if (turn.answer) {
        parts.push(`<assistant_final_answer>\n${turn.answer}\n</assistant_final_answer>`)
      }
    }
    parts.push('</conversation>')
    return parts.join('\n\n')
  }

  /**
   * 导出会话的精简对话文本（复制用）与原始 .jsonl 文件路径。
   */
  public async getSessionExport(
    sessionId: string
  ): Promise<{ filePath: string | null; transcript: string }> {
    const filePath = (await this.findSessionFile(sessionId)) ?? null

    const active = this.deps.getActiveSession(sessionId)
    let branch: Array<{ id?: string; type?: string; message?: { role?: string; content?: unknown } }> = []
    let rawInputs: Map<string, string> | undefined
    let title = '新对话'
    if (active) {
      title = this.resolveLiveSessionTitle(sessionId, active)
      rawInputs = active.rawUserInputByEntryId
      try {
        branch = active.session.sessionManager.getBranch()
      } catch {
        branch = []
      }
    } else {
      if (!filePath) {
        return { filePath: null, transcript: '' }
      }
      const { SessionManager } = await this.deps.getPi()
      const manager = SessionManager.open(filePath, this.deps.sessionsDir)
      rawInputs = this.deps.loadRawUserInputsFromSession(manager)
      title = (manager.getSessionName() || '').trim() || title
      if (title === '新对话') {
        const cached = this.sessionMetaCache.get(filePath)?.meta
        const metaTitle = cached?.name || cached?.firstMessage
        if (metaTitle) title = metaTitle.slice(0, 48)
      }
      try {
        branch = manager.getBranch()
      } catch {
        branch = []
      }
    }

    return { filePath, transcript: this.buildExportTranscript(title, branch, rawInputs) }
  }

  /**
   * Read only the first 8KB of a .jsonl file to extract the session header `id`
   * (falling back to full read only if the first line exceeds 8KB).
   */
  private async readSessionHeaderId(fullPath: string): Promise<string | undefined> {
    const handle = await open(fullPath, 'r')
    try {
      const buf = Buffer.allocUnsafe(SESSION_HEADER_PEEK_BYTES)
      const { bytesRead } = await handle.read(buf, 0, SESSION_HEADER_PEEK_BYTES, 0)
      if (bytesRead <= 0) return undefined
      const slice = buf.toString('utf8', 0, bytesRead)
      const newlineIdx = slice.indexOf('\n')
      let firstLine: string
      if (newlineIdx >= 0) {
        firstLine = slice.slice(0, newlineIdx)
      } else if (bytesRead === SESSION_HEADER_PEEK_BYTES) {
        const full = await readFile(fullPath, 'utf8')
        const fullNl = full.indexOf('\n')
        firstLine = fullNl >= 0 ? full.slice(0, fullNl) : full
      } else {
        firstLine = slice
      }
      if (!firstLine.trim()) return undefined
      const header = JSON.parse(firstLine) as { type?: string; id?: string }
      return header.type === 'session' && typeof header.id === 'string' ? header.id : undefined
    } finally {
      await handle.close()
    }
  }

  /**
   * Locate the on-disk .jsonl file for a session id by matching the header's
   * `id` field.
   */
  public async findSessionFile(sessionId: string): Promise<string | undefined> {
    const cachedPath = this.sessionFilePathCache.get(sessionId)
    if (cachedPath) {
      try {
        const headerId = await this.readSessionHeaderId(cachedPath)
        if (headerId === sessionId) return cachedPath
      } catch {
        // cache stale; fall through to dir scan
      }
      this.sessionFilePathCache.delete(sessionId)
    }

    for (const [filePath, entry] of this.sessionMetaCache.entries()) {
      if (entry.meta?.id === sessionId) {
        try {
          await stat(filePath)
          this.sessionFilePathCache.set(sessionId, filePath)
          return filePath
        } catch {
          this.sessionMetaCache.delete(filePath)
        }
      }
    }

    try {
      const files = (await readdir(this.deps.sessionsDir)).filter((f) => f.endsWith('.jsonl'))
      files.sort((a, b) => {
        const aHit = a.includes(sessionId) ? 0 : 1
        const bHit = b.includes(sessionId) ? 0 : 1
        return aHit - bHit
      })
      for (const file of files) {
        const fullPath = join(this.deps.sessionsDir, file)
        try {
          const headerId = await this.readSessionHeaderId(fullPath)
          if (headerId) {
            this.sessionFilePathCache.set(headerId, fullPath)
            if (headerId === sessionId) {
              return fullPath
            }
          }
        } catch {
          // ignore unreadable entries
        }
      }
    } catch {
      // intentionally ignored
    }
    return undefined
  }

  /**
   * Rename a session's display title.
   */
  public async renameSession(sessionId: string, name: string): Promise<void> {
    const sanitized = name.replace(/[\r\n]+/g, ' ').trim()
    if (!sanitized) {
      throw new Error('会话标题不能为空')
    }

    const active = this.deps.getActiveSession(sessionId)
    if (active) {
      active.session.setSessionName(sanitized)
      active.title = sanitized
      return
    }

    const sessionFile = await this.findSessionFile(sessionId)
    if (!sessionFile) {
      throw new Error(`Session ${sessionId} not found on disk`)
    }
    const { SessionManager } = await this.deps.getPi()
    const manager = SessionManager.open(sessionFile, this.deps.sessionsDir)
    manager.appendSessionInfo(sanitized)
  }

  private normalizeSessionPath(p: string): string {
    return resolve(p).replace(/\\/g, '/').toLowerCase()
  }

  public resolveLiveSessionTitle(sessionId: string, active: HistoryActiveSessionHandle): string {
    try {
      const liveName = active.session.sessionManager.getSessionName()
      if (liveName && liveName.trim()) return liveName.trim().slice(0, 48)
    } catch {
      // intentionally ignored
    }
    if (active.title && active.title.trim()) {
      return active.title.trim().slice(0, 48)
    }
    try {
      const branch = active.session.sessionManager.getBranch()
      for (const entry of branch) {
        if (entry.type === 'message' && entry.message?.role === 'user') {
          const text =
            active.rawUserInputByEntryId?.get(entry.id) ??
            this.deps.extractUserText(entry.message.content)
          if (text) return text.slice(0, 48)
        }
      }
    } catch {
      // intentionally ignored
    }
    const cachedFile = this.sessionFilePathCache.get(sessionId)
    if (cachedFile) {
      const meta = this.sessionMetaCache.get(cachedFile)?.meta
      const metaTitle = meta?.name || meta?.firstMessage
      if (metaTitle) return metaTitle.slice(0, 48)
    }
    return '新会话'
  }

  public countRenderableContextMessages(sessionManager: HistorySessionManagerLike): number {
    try {
      const entries = sessionManager.buildContextEntries()
      let count = 0
      for (const entry of entries) {
        if (
          entry.type === 'message' &&
          (entry.message?.role === 'user' || entry.message?.role === 'assistant')
        ) {
          count++
        }
      }
      return count
    } catch {
      return 0
    }
  }

  private inspectBranchForkState(sessionManager: HistorySessionManagerLike): {
    forkOriginEntryId?: string
    forkData?: ForkOriginCustomData
    firstBranchMessage?: string
  } {
    const branch = sessionManager.getBranch()
    const rawInputs = this.deps.loadRawUserInputsFromSession(sessionManager)
    let forkOriginEntryId: string | undefined
    let forkData: ForkOriginCustomData | undefined
    let firstBranchMessage: string | undefined

    for (const entry of branch) {
      if (entry.type === 'custom' && entry.customType === FORK_ORIGIN_CUSTOM_TYPE) {
        forkOriginEntryId = entry.id
        forkData = (entry.data as ForkOriginCustomData | undefined) ?? undefined
        firstBranchMessage = undefined
        continue
      }
      if (
        forkOriginEntryId &&
        !firstBranchMessage &&
        entry.type === 'message' &&
        entry.message?.role === 'user'
      ) {
        const text = rawInputs.get(entry.id) ?? this.deps.extractUserText(entry.message.content)
        if (text) firstBranchMessage = text
      }
    }

    return { forkOriginEntryId, forkData, firstBranchMessage }
  }

  /** 扫描分支自定义条目判定该会话是否为 Worker（子 Agent）内部会话。 */
  public inspectWorkerOriginState(sessionManager: HistorySessionManagerLike): boolean {
    try {
      for (const entry of sessionManager.getBranch()) {
        if (entry.type === 'custom' && entry.customType === WORKER_ORIGIN_CUSTOM_TYPE) {
          return true
        }
      }
    } catch {
      // branch 读取失败按非 worker 处理，不误伤正常会话
    }
    return false
  }

  public async resolveForkOrigin(
    sessionManager: HistorySessionManagerLike
  ): Promise<AgentForkOrigin | undefined> {
    const header = sessionManager.getHeader()
    const parentSessionPath = header?.parentSession
    const { forkOriginEntryId, forkData, firstBranchMessage: _unused } =
      this.inspectBranchForkState(sessionManager)

    if (!parentSessionPath && !forkData) {
      return undefined
    }

    let inheritedMessageCount: number | undefined
    if (forkOriginEntryId) {
      const contextEntries = sessionManager.buildContextEntries()
      const idx = contextEntries.findIndex((entry) => entry.id === forkOriginEntryId)
      if (idx >= 0) {
        let count = 0
        for (let i = 0; i < idx; i++) {
          const entry = contextEntries[i]
          if (
            entry.type === 'message' &&
            (entry.message?.role === 'user' || entry.message?.role === 'assistant')
          ) {
            count++
          }
        }
        inheritedMessageCount = count
      } else {
        // Compaction occurred after the fork marker; anchor at top of retained context.
        inheritedMessageCount = 0
      }
    }

    let parentSessionId = forkData?.parentSessionId
    let parentSessionTitle = forkData?.parentSessionTitle
    let parentExists = false

    const activeById = parentSessionId ? this.deps.getActiveSession(parentSessionId) : undefined
    if (parentSessionId && activeById) {
      parentExists = true
      parentSessionTitle = this.resolveLiveSessionTitle(parentSessionId, activeById)
    } else {
      let resolvedParentPath: string | undefined
      if (parentSessionId) {
        resolvedParentPath = await this.findSessionFile(parentSessionId)
      }
      if (!resolvedParentPath && parentSessionPath && existsSync(parentSessionPath)) {
        resolvedParentPath = parentSessionPath
      }
      if (resolvedParentPath) {
        try {
          const info = await stat(resolvedParentPath)
          if (info.isFile()) {
            const cached = this.sessionMetaCache.get(resolvedParentPath)
            const meta =
              cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs
                ? cached.meta
                : await this.parseDiskSessionFile(resolvedParentPath, info.mtimeMs)
            if (meta) {
              this.sessionMetaCache.set(resolvedParentPath, {
                size: info.size,
                mtimeMs: info.mtimeMs,
                meta
              })
              this.sessionFilePathCache.set(meta.id, resolvedParentPath)
              parentSessionId = meta.id
              const activeParent = this.deps.getActiveSession(meta.id)
              parentSessionTitle = activeParent
                ? this.resolveLiveSessionTitle(meta.id, activeParent)
                : (meta.name || meta.firstMessage || '新会话').slice(0, 48)
              parentExists = true
            }
          }
        } catch {
          // ignore unreadable parent
        }
      }
    }

    return {
      parentSessionId,
      parentSessionTitle: parentSessionTitle || '原对话',
      inheritedMessageCount,
      parentExists
    }
  }

  /**
   * Stream-parse a single .jsonl session file once to build both list metadata and model.
   * Cached by { filePath, size, mtimeMs } so unchanged files are never re-read.
   */
  public async parseDiskSessionFile(
    filePath: string,
    fallbackMtimeMs: number
  ): Promise<DiskSessionMeta | null> {
    const stream = createReadStream(filePath, { encoding: 'utf8' })
    const rl = createInterface({ input: stream, crlfDelay: Infinity })
    let header: { id?: string; cwd?: string; timestamp?: string; parentSession?: string } | null =
      null
    let name: string | undefined
    let model: string | undefined
    let messageCount = 0
    let firstMessage = ''
    let firstMessageEntryId: string | undefined
    let sawForkOrigin = false
    let forkParentId: string | undefined
    let forkParentTitle: string | undefined
    let firstBranchMessage = ''
    let firstBranchEntryId: string | undefined
    let lastActivityTime = 0
    let isWorkerSession = false

    try {
      for await (const line of rl) {
        if (!line) continue
        let entry: Record<string, unknown>
        try {
          entry = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        if (!header) {
          if (entry.type !== 'session' || typeof entry.id !== 'string') {
            return null
          }
          header = {
            id: entry.id,
            cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
            timestamp: typeof entry.timestamp === 'string' ? entry.timestamp : undefined,
            parentSession: typeof entry.parentSession === 'string' ? entry.parentSession : undefined
          }
          continue
        }
        if (entry.type === 'session_info') {
          const rawName = typeof entry.name === 'string' ? entry.name.trim() : ''
          name = rawName || undefined
          continue
        }
        if (entry.type === 'custom' && entry.customType === FORK_ORIGIN_CUSTOM_TYPE) {
          const data = entry.data as ForkOriginCustomData | undefined
          sawForkOrigin = true
          forkParentId =
            typeof data?.parentSessionId === 'string' ? data.parentSessionId : forkParentId
          forkParentTitle =
            typeof data?.parentSessionTitle === 'string' ? data.parentSessionTitle : forkParentTitle
          firstBranchMessage = ''
          firstBranchEntryId = undefined
          continue
        }
        if (entry.type === 'custom' && entry.customType === WORKER_ORIGIN_CUSTOM_TYPE) {
          isWorkerSession = true
          continue
        }
        if (entry.type === 'custom' && entry.customType === USER_RAW_INPUT_CUSTOM_TYPE) {
          const data = entry.data as UserRawInputCustomData | undefined
          if (
            typeof data?.entryId === 'string' &&
            typeof data.rawText === 'string' &&
            data.rawText.trim()
          ) {
            const rawText = data.rawText.trim()
            if (firstMessageEntryId === data.entryId) firstMessage = rawText
            if (firstBranchEntryId === data.entryId) firstBranchMessage = rawText
          }
          continue
        }
        if (entry.type === 'model_change') {
          const modelId = typeof entry.modelId === 'string' ? entry.modelId : ''
          const provider = typeof entry.provider === 'string' ? entry.provider : ''
          if (modelId) {
            model = provider ? `${provider}/${modelId}` : modelId
          }
          continue
        }
        if (entry.type !== 'message') continue

        messageCount++
        const msg = entry.message as
          | { role?: string; content?: unknown; timestamp?: unknown }
          | undefined
        if (msg && typeof msg.timestamp === 'number' && Number.isFinite(msg.timestamp)) {
          lastActivityTime = Math.max(lastActivityTime, msg.timestamp)
        } else if (typeof entry.timestamp === 'string') {
          const parsed = Date.parse(entry.timestamp)
          if (!Number.isNaN(parsed)) {
            lastActivityTime = Math.max(lastActivityTime, parsed)
          }
        }
        if (msg?.role === 'user') {
          const text = this.deps.extractUserText(msg.content)
          const entryId = typeof entry.id === 'string' ? entry.id : undefined
          if (text) {
            if (!firstMessage) {
              firstMessage = text
              firstMessageEntryId = entryId
            }
            if (sawForkOrigin && !firstBranchMessage) {
              firstBranchMessage = text
              firstBranchEntryId = entryId
            }
          }
        }
      }
    } catch {
      return null
    } finally {
      rl.close()
      stream.destroy()
    }

    if (!header?.id) return null
    const headerTime = header.timestamp ? Date.parse(header.timestamp) : NaN
    const createdAt = !Number.isNaN(headerTime) ? headerTime : fallbackMtimeMs
    const updatedAt =
      lastActivityTime > 0
        ? lastActivityTime
        : !Number.isNaN(headerTime)
          ? headerTime
          : fallbackMtimeMs

    return {
      id: header.id,
      filePath,
      cwd: header.cwd ?? '',
      name,
      firstMessage: firstMessage || '(no messages)',
      parentSessionPath: header.parentSession,
      forkParentId,
      forkParentTitle,
      firstBranchMessage: firstBranchMessage || undefined,
      messageCount,
      createdAt,
      updatedAt,
      model,
      isWorker: isWorkerSession || undefined
    }
  }

  public async listSessions(): Promise<SessionListItem[]> {
    await mkdir(this.deps.sessionsDir, { recursive: true })
    const pinnedHistorySessionIds = this.deps.readHistoryPinnedSessionIds()
    let files: string[] = []
    try {
      files = (await readdir(this.deps.sessionsDir)).filter((f) => f.endsWith('.jsonl'))
    } catch {
      files = []
    }

    const currentPaths = new Set(files.map((f) => join(this.deps.sessionsDir, f)))
    for (const cachedPath of this.sessionMetaCache.keys()) {
      if (!currentPaths.has(cachedPath)) {
        const prev = this.sessionMetaCache.get(cachedPath)
        if (prev?.meta?.id) this.sessionFilePathCache.delete(prev.meta.id)
        this.sessionMetaCache.delete(cachedPath)
      }
    }

    const diskSessions: DiskSessionMeta[] = []
    const STAT_CONCURRENCY = 16
    let idx = 0
    const workers = Array.from({ length: Math.min(STAT_CONCURRENCY, files.length) }, async () => {
      while (idx < files.length) {
        const file = files[idx++]
        const fullPath = join(this.deps.sessionsDir, file)
        try {
          const info = await stat(fullPath)
          if (!info.isFile()) continue
          const cached = this.sessionMetaCache.get(fullPath)
          if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) {
            if (cached.meta) diskSessions.push(cached.meta)
            continue
          }
          const meta = await this.parseDiskSessionFile(fullPath, info.mtimeMs)
          this.sessionMetaCache.set(fullPath, { size: info.size, mtimeMs: info.mtimeMs, meta })
          if (meta) {
            this.sessionFilePathCache.set(meta.id, fullPath)
            diskSessions.push(meta)
          }
        } catch {
          // ignore unreadable entry
        }
      }
    })
    await Promise.all(workers)

    const result: SessionListItem[] = []
    const seen = new Set<string>()
    const diskTitleById = new Map<string, string>()
    const diskNameById = new Map<string, string>()
    const pathToId = new Map<string, string>()
    const diskMetaById = new Map<string, DiskSessionMeta>()

    for (const item of diskSessions) {
      diskMetaById.set(item.id, item)
      pathToId.set(this.normalizeSessionPath(item.filePath), item.id)
      if (item.firstMessage) {
        diskTitleById.set(item.id, item.firstMessage)
      }
      if (item.name) {
        diskNameById.set(item.id, item.name)
      }
    }

    const titleById = new Map<string, string>()
    for (const item of diskSessions) {
      titleById.set(item.id, (item.name || item.firstMessage || '新会话').slice(0, 48))
    }
    const activeEntries = Array.from(this.deps.listActiveSessions())
    for (const [id, active] of activeEntries) {
      const liveTitle = this.resolveLiveSessionTitle(id, active)
      titleById.set(id, liveTitle)
      const sessionFile = active.session.sessionManager.getSessionFile()
      if (sessionFile) {
        pathToId.set(this.normalizeSessionPath(sessionFile), id)
      }
    }

    const workerSessionsHidden = this.deps.getWorkerSessionsHidden()
    for (const [id, active] of activeEntries) {
      const messageCount = active.session.agent.state.messages?.length ?? 0
      if (messageCount === 0) continue
      if (workerSessionsHidden) {
        if (
          diskMetaById.get(id)?.isWorker ||
          this.inspectWorkerOriginState(active.session.sessionManager)
        ) {
          continue
        }
      }
      const liveName = (() => {
        try {
          return active.session.sessionManager.getSessionName()
        } catch {
          return undefined
        }
      })()
      const headerParentPath = active.session.sessionManager.getHeader()?.parentSession
      const branchState = this.inspectBranchForkState(active.session.sessionManager)
      const diskMeta = diskMetaById.get(id)
      const resolvedParentId =
        branchState.forkData?.parentSessionId ??
        (headerParentPath ? pathToId.get(this.normalizeSessionPath(headerParentPath)) : undefined) ??
        diskMeta?.forkParentId
      const isFork = Boolean(
        resolvedParentId || headerParentPath || branchState.forkData || diskMeta?.parentSessionPath
      )
      const resolvedParentTitle = resolvedParentId
        ? (titleById.get(resolvedParentId) ??
          branchState.forkData?.parentSessionTitle ??
          diskMeta?.forkParentTitle)
        : (branchState.forkData?.parentSessionTitle ?? diskMeta?.forkParentTitle)
      const rawBranchMsg = branchState.firstBranchMessage ?? diskMeta?.firstBranchMessage

      const pendingApprovalCount = this.deps.getPendingApprovalCount(id)

      result.push({
        id,
        title: (liveName || active.title || diskTitleById.get(id) || '新会话').slice(0, 48),
        name: liveName ?? diskNameById.get(id),
        createdAt: active.createdAt,
        updatedAt: active.updatedAt,
        cwd: active.cwd,
        model: this.deps.readNextMessageModel(id)?.modelId ?? active.modelId,
        isRunning: active.isRunning ?? false,
        ...(pendingApprovalCount > 0 ? { pendingApprovalCount } : {}),
        ...(isFork
          ? {
              parentSessionId: resolvedParentId,
              parentSessionTitle: resolvedParentTitle,
              firstBranchMessage: rawBranchMsg ? rawBranchMsg.slice(0, 64) : undefined
            }
          : {})
      })
      seen.add(id)
    }

    for (const item of diskSessions) {
      if (!seen.has(item.id)) {
        if (item.messageCount === 0) continue
        if (workerSessionsHidden && item.isWorker) continue
        const resolvedParentId =
          item.forkParentId ??
          (item.parentSessionPath
            ? pathToId.get(this.normalizeSessionPath(item.parentSessionPath))
            : undefined)
        const isFork = Boolean(resolvedParentId || item.parentSessionPath || item.forkParentTitle)
        const resolvedParentTitle = resolvedParentId
          ? (titleById.get(resolvedParentId) ?? item.forkParentTitle)
          : item.forkParentTitle

        result.push({
          id: item.id,
          title: (item.name || item.firstMessage || '新会话').slice(0, 48),
          name: item.name,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
          cwd: item.cwd,
          model: item.model,
          ...(isFork
            ? {
                parentSessionId: resolvedParentId,
                parentSessionTitle: resolvedParentTitle,
                firstBranchMessage: item.firstBranchMessage
                  ? item.firstBranchMessage.slice(0, 64)
                  : undefined
              }
            : {})
        })
        seen.add(item.id)
      }
    }

    return result
      .map((item) =>
        pinnedHistorySessionIds.has(item.id) ? { ...item, pinned: true } : item
      )
      .sort(
        (a, b) =>
          Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt
      )
  }
}
