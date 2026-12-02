import { randomUUID } from 'crypto'
import { readFile, stat } from 'fs/promises'
import path from 'path'
import type { MindmapTask, NoteConversation, MindmapModifyRequest, MindmapCandidate, MindmapGenerationSession, ConversationMindmap, MindmapSourceContext, MindmapMaterial } from '../../shared/types/notes'
import { applyMindmapTextEdits, buildMindmapEditPrompt, mergeMindmapCandidate, normalizeMindmapNewlines, parseMindmapModifyResponse, validateMindmapMarkdown } from '../../shared/utils/mindmapEdits'
import { buildDocumentMindmapPrompt, buildMindmapPrompt, inspectMindmapOutline, isBlankMindmapContent, isMindmapFileMaterial, MINDMAP_DOCUMENT_LIMIT_BYTES, MINDMAP_INPUT_LIMIT, MINDMAP_TAGS } from '../../shared/utils/mindmap'
import { generateMindmapPageStateScript, generateMindmapResponseScript, type MindmapResponse } from '../../shared/utils/webviewScripts'
import { isConversationUrlForPlatform } from '../../shared/utils/conversationUrl'
import { automationService } from './AutomationService'
import { sessionManager } from './SessionManager'
import type { NoteManager } from '../noteManager'
import type { MindmapLibraryService } from './mindmapLibraryService'
import type { BrowserWindow } from 'electron'
import { showBackgroundPreview } from '../webviewManager'

const TERMINAL_PHASES = ['done', 'error', 'cancelled']
const sessionKey = (id: string): string => `__mindmap_${id}`
const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const CONFLICT = '导图在生成期间发生了修改，请基于当前版本重新调整'
const IDLE_TIMEOUT = 2 * 60_000
const TEMPORARY_IDLE_TIMEOUT = 10 * 60_000

export type { MindmapMaterial }

function attachmentBaseName(fileName: string): string {
  // 只剥常见文档扩展名，不能把所有点号后缀都当扩展名（标题里常有 `v1.2` 这类版本号）。
  return fileName.replace(/\.(?:pdf|docx?|docm|pptx?|pptm|html?|md|markdown|txt)$/i, '')
}

function conversationAttachmentName(source: NoteConversation): string {
  // 平台自动生成的会话标题常常就是「将 conversation 生成思维导图」这类占位名，
  // 不能直接当附件名。优先取 Markdown 里第一个用户提问的首行，标题只作兜底。
  const snapshot = source.snapshot || ''
  const userBlock = snapshot.match(/<user(?:\s+[^>]*)?>([\s\S]*?)<\/user>/i)?.[1] || snapshot
  const firstLine = userBlock
    .split('\n')
    .map(line => line.replace(/^[#>*\-\s]+/, '').trim())
    .find(Boolean) || ''
  const savedTitle = source.title.trim()
  const usableTitle = isPlaceholderTitle(savedTitle) ? '' : savedTitle
  const title = source.workbench
    ? usableTitle || 'conversation'
    : (firstLine.slice(0, 60).trim() || usableTitle || 'conversation')
  // 工作台文档的标题就是文件名，先去掉原扩展名，避免出现 `报告.md.md`；
  // 对话标题可能含 `v1.2` 这类版本号，不能按任意后缀截断。
  // 提示词要写“来源文件：<名>”，附件名里的扩展名由调用方统一补，避免重复出现 `.md.md`。
  return `${source.workbench ? attachmentBaseName(title) : title.replace(/\.md$/i, '')}.md`
}

function isPlaceholderTitle(title: string): boolean {
  return /^(?:将\s*)?conversation(?:\s*生成.*)?$/i.test(title.trim())
}

async function assertFileMaterial(filePath: string): Promise<void> {
  const info = await stat(filePath).catch(() => null)
  if (!info?.isFile()) throw new Error('文件不存在或无法读取，请重新选择文档')
  if (info.size > MINDMAP_DOCUMENT_LIMIT_BYTES) {
    throw new Error(`文档超过 ${MINDMAP_DOCUMENT_LIMIT_BYTES / 1024 / 1024}MB 上传上限`)
  }
}

function waitFor<T>(operation: Promise<T>, timeoutMs: number, stage: string, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => finish(new Error(`${stage}超时，网页操作未返回`)), timeoutMs)
    const aborted = (): void => finish(new Error('任务已中止'))
    const finish = (error?: Error, value?: T): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', aborted)
      if (error) reject(error)
      else resolve(value as T)
    }
    signal.addEventListener('abort', aborted, { once: true })
    operation.then(value => finish(undefined, value), error => finish(error instanceof Error ? error : new Error(String(error))))
    if (signal.aborted) aborted()
  })
}

export class MindmapService {
  private task: MindmapTask | null = null
  private controller: AbortController | null = null
  private ownerId = 0
  private idle: { key: string; mapId: string; platformId: string; initialized: boolean; pendingAttachment?: boolean } | null = null
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private lastPage: { taskId: string; key: string; mapId: string; initialized: boolean; binding: MindmapGenerationSession } | null = null
  private trackedWindows = new WeakSet<BrowserWindow>()
  private candidates = new Map<number, Map<string, MindmapCandidate>>()
  private generationSessions = new Map<string, MindmapGenerationSession>()
  private applying = new Set<string>()

  constructor(private notes: NoteManager, private notify: (task: MindmapTask) => void, private notesChanged: () => void, private library: MindmapLibraryService) {}

  getTask(): MindmapTask | null { return this.task ? { ...this.task } : null }

  private async hydrateWorkbenchSource<T extends NoteConversation | null>(source: T): Promise<T> {
    if (!source) return source
    if (!source.workbench) return source
    try {
      const content = await readFile(path.join(source.workbench.workspaceRoot, source.workbench.relativePath), 'utf8')
      return { ...source, snapshot: content }
    } catch {
      throw new Error('工作台文档不可读，请重新打开文档后重试')
    }
  }

  /**
   * 启动生成任务。conversation 可为 null（材料直达：选区/独立生成，无来源会话记录）——
   * 此时 material 必须提供内容，成图按 generateTarget 落库，不建伪会话记录。
   */
  async start(conversation: NoteConversation | null, platform: string, additionalRequirements = '', ownerId = 0, material?: MindmapMaterial, generateTarget?: 'global' | string, overwriteMindmap?: { id: string; root: string }): Promise<MindmapTask> {
    conversation = await this.hydrateWorkbenchSource(conversation)
    if (this.task && !TERMINAL_PHASES.includes(this.task.phase)) throw new Error('已有导图正在生成，请等待或取消后再试')
    if (!conversation && !material) throw new Error('材料直达生成必须提供内容')
    if (material && isMindmapFileMaterial(material.kind)) {
      if (!material.filePath) throw new Error('文件材料缺少路径，请重新选择文档')
      await assertFileMaterial(material.filePath)
    } else {
      const input = material ? material.text || '' : conversation?.snapshot || ''
      if (input.length > MINDMAP_INPUT_LIMIT) {
        throw new Error(material
          ? material.kind === 'webpage'
            ? '网页正文超过 60000 字符，请选择内容更短的网页；内容未截断'
            : '文档超过 60000 字符，请选中其中一段生成；内容未截断'
          : '对话超过 60000 字符，暂不支持直接生成；内容未截断')
      }
      if (!input.trim()) throw new Error(material ? '没有可整理的内容' : '没有可整理的对话内容')
    }
    await automationService.getPlatformSelectors(platform)
    // 异步检查后再检查一次，防止两个窗口同时启动。
    if (this.task && !TERMINAL_PHASES.includes(this.task.phase)) throw new Error('已有导图正在生成')
    this.releaseIdle()
    this.lastPage = null
    this.ownerId = ownerId
    this.controller = new AbortController()
    const task: MindmapTask = { id: randomUUID(), conversationId: conversation?.id || '', sourceTitle: conversation?.title || material?.fileName || '思维导图', platform, phase: 'loading', kind: 'generate' }
    this.task = task
    this.notify({ ...task })
    void this.run(task, conversation, this.controller.signal, additionalRequirements, undefined, material, generateTarget, overwriteMindmap)
    return { ...task }
  }

  private releaseIdle(): void {
    this.clearIdleTimer()
    const idle = this.idle
    this.idle = null
    if (idle) sessionManager.destroySession(idle.key)
  }

  private clearIdleTimer(): void {
    clearTimeout(this.idleTimer)
    this.idleTimer = undefined
  }

  private trackWindow(key: string): void {
    const window = sessionManager.getSession(key)
    if (!window || this.trackedWindows.has(window)) return
    this.trackedWindows.add(window)
    window.on('show', () => { if (this.idle?.key === key) this.clearIdleTimer() })
    window.on('hide', () => {
      if (this.task && this.idle?.key === key) this.scheduleIdleRelease(this.task, key)
    })
    window.on('closed', () => {
      if (this.idle?.key === key) {
        this.clearIdleTimer()
        this.idle = null
      }
    })
  }

  private async retainTerminalPage(task: MindmapTask, key: string): Promise<void> {
    if (this.task?.id !== task.id || !TERMINAL_PHASES.includes(task.phase) || this.idle?.key !== key) return
    const window = sessionManager.getSession(key)
    if (!window) return
    window.webContents.setBackgroundThrottling(true)
    const binding = await this.sessionBinding(task.platform, window.webContents.getURL()).catch(() => ({ platformId: task.platform } as MindmapGenerationSession))
    if (this.task?.id !== task.id || !TERMINAL_PHASES.includes(task.phase) || this.idle?.key !== key || window.isDestroyed()) return
    this.lastPage = { taskId: task.id, key, mapId: this.idle.mapId, initialized: this.idle.initialized, binding }
    this.generationSessions.set(this.idle.mapId, binding)
    this.scheduleIdleRelease(task, key)
  }

  private scheduleIdleRelease(task: MindmapTask, key: string): void {
    if (this.task?.id !== task.id || !TERMINAL_PHASES.includes(task.phase) || this.idle?.key !== key) return
    const window = sessionManager.getSession(key)
    if (!window) return
    this.clearIdleTimer()
    if (window.isVisible()) return
    if (task.phase === 'cancelled') { this.releaseIdle(); return }
    const timeout = this.lastPage?.binding.conversationUrl ? IDLE_TIMEOUT : TEMPORARY_IDLE_TIMEOUT
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined
      if (this.task?.id === task.id && TERMINAL_PHASES.includes(task.phase) && this.idle?.key === key && !window.isDestroyed() && !window.isVisible()) this.releaseIdle()
    }, timeout)
  }

  getCandidate(ownerId: number, mapId: string): MindmapCandidate | null {
    const candidate = this.candidates.get(ownerId)?.get(mapId)
    return candidate ? { ...candidate, generationSession: { ...candidate.generationSession } } : null
  }

  private async checkBase(candidate: Pick<MindmapCandidate, 'mindmapId' | 'baseUpdatedAt' | 'baseMarkdown' | 'baseTitle'>): Promise<ConversationMindmap> {
    const resolved = await this.library.resolveMindmap(candidate.mindmapId)
    if (!resolved || resolved.duplicate) throw new Error('导图不存在')
    const file = resolved.entry
    if (normalizeMindmapNewlines(file.markdown) !== candidate.baseMarkdown || file.title !== candidate.baseTitle) throw new Error(CONFLICT)
    return {
      id: file.id, title: file.title, markdown: file.markdown, platform: file.platform || '',
      sourceRevision: 0, createdAt: file.updatedAt, updatedAt: file.updatedAt,
      source: file.source, fileSync: file.fileSync
    }
  }

  private rebaseCandidate(candidate: MindmapCandidate, map: ConversationMindmap): MindmapCandidate {
    return {
      ...candidate,
      candidateMarkdown: mergeMindmapCandidate(candidate.baseMarkdown, candidate.candidateMarkdown, map.markdown),
      baseMarkdown: normalizeMindmapNewlines(map.markdown), baseTitle: map.title, baseUpdatedAt: map.updatedAt
    }
  }

  /**
   * 由导图文件的 source 推导来源上下文记录：
   * http(s) 开头 → 会话来源，按 URL 找笔记记录；
   * vault 库里的相对路径 → 文档来源，找/建工作台记录；
   * 空 source → 独立导图，没有来源上下文记录。
   */
  private async resolveSourceNote(resolved: { root: string; scope: 'global' | 'vault'; entry: { source: string; platform?: string } }): Promise<NoteConversation | null> {
    const source = resolved.entry.source
    if (!source) return null
    if (/^https?:\/\//.test(source)) {
      return (await this.notes.findConversationByUrl(source)) ?? null
    }
    if (resolved.scope === 'vault') {
      return (await this.notes.findWorkbenchSource(resolved.root, source)) ?? null
    }
    return null
  }

  async modify(request: MindmapModifyRequest, ownerId: number, loadContext?: (source: NoteConversation | null, mapRef: { source: string; platform?: string; root: string; scope: 'global' | 'vault' }) => Promise<MindmapSourceContext>): Promise<MindmapTask> {
    if (!request || (request.conversationId !== undefined && typeof request.conversationId !== 'string') || typeof request.mindmapId !== 'string' || !Number.isFinite(request.expectedUpdatedAt) || typeof request.platformId !== 'string' || typeof request.instructions !== 'string' || !request.instructions.trim() || request.instructions.length > 1000 || (request.newSession !== undefined && typeof request.newSession !== 'boolean') || (request.candidateId !== undefined && typeof request.candidateId !== 'string')) throw new Error('调整参数无效，请输入不超过 1000 字符的要求')
    if ((request.includeSourceContext !== undefined && typeof request.includeSourceContext !== 'boolean') || (request.source !== undefined && (!request.source || (request.source.webContentsId !== undefined && (!Number.isInteger(request.source.webContentsId) || request.source.webContentsId <= 0)) || typeof request.source.platformId !== 'string' || !request.source.platformId || typeof request.source.name !== 'string' || request.source.name.length > 200))) throw new Error('来源上下文参数无效')
    if (this.task && !TERMINAL_PHASES.includes(this.task.phase)) throw new Error('已有导图任务正在执行')
    const resolved = await this.library.resolveMindmap(request.mindmapId)
    if (!resolved || resolved.duplicate) throw new Error('导图不存在')
    const file = resolved.entry
    if (file.updatedAt !== request.expectedUpdatedAt) throw new Error(CONFLICT)
    // 导图以文件 id 为主键；conversationId 只是调用方带的来源引用，实际由 source 推导。
    const source = await this.resolveSourceNote(resolved)
    const map: ConversationMindmap = {
      id: file.id, title: file.title, markdown: file.markdown, platform: file.platform || '',
      sourceRevision: 0, createdAt: file.updatedAt, updatedAt: file.updatedAt,
      source: file.source, fileSync: file.fileSync
    }
    const previous = this.getCandidate(ownerId, map.id)
    if (request.candidateId && (previous?.id !== request.candidateId || previous.mindmapId !== map.id)) throw new Error('候选已失效，请重新打开导图')
    // 工作台导图文件不保存生成会话；网页释放后仍可从进程内记录恢复原生成页。
    const known = this.generationSessions.get(map.id) ||
      (this.lastPage?.mapId === map.id ? this.lastPage.binding : undefined)
    const retained = !request.newSession && known?.platformId === request.platformId ? known : undefined
    const base: MindmapCandidate = request.candidateId && previous ? this.rebaseCandidate(previous, map) : {
      id: '', conversationId: source?.id || '', mindmapId: map.id, baseMarkdown: normalizeMindmapNewlines(map.markdown), baseTitle: map.title, baseUpdatedAt: map.updatedAt,
      candidateMarkdown: normalizeMindmapNewlines(map.markdown),
      generationSession: retained || { platformId: request.platformId }
    }
    await this.checkBase(base)
    if (base.candidateMarkdown.length + normalizeMindmapNewlines(request.instructions).length > MINDMAP_INPUT_LIMIT) throw new Error('导图与修改要求合计超过 60000 字符，请缩小内容；未截断')
    validateMindmapMarkdown(base.candidateMarkdown)
    await automationService.getPlatformSelectors(request.platformId)
    if (this.task && !TERMINAL_PHASES.includes(this.task.phase)) throw new Error('已有导图任务正在执行')
    if (this.applying.has(`${ownerId}:${map.id}`)) throw new Error('正在应用候选，请稍候')
    if (this.idle?.mapId !== map.id || this.idle.platformId !== request.platformId || request.newSession || this.idle.pendingAttachment) this.releaseIdle()
    this.clearIdleTimer()
    this.lastPage = null
    this.controller = new AbortController()
    this.ownerId = ownerId
    // Keep the previous candidate usable if this follow-up fails or makes no changes.
    if (request.candidateId) this.candidates.get(ownerId)?.set(map.id, base)
    const task: MindmapTask = { id: randomUUID(), kind: 'modify', conversationId: source?.id || '', mindmapId: map.id, sourceTitle: source?.title || map.title, platform: request.platformId, phase: 'loading', baseUpdatedAt: base.baseUpdatedAt }
    this.task = task
    this.notify({ ...task })
    void this.run(task, source, this.controller.signal, request.instructions, {
      base,
      newSession: request.newSession === true,
      includeSourceContext: request.includeSourceContext === true,
      loadContext: loadContext ? (note: NoteConversation | null) => loadContext(note, { source: file.source, platform: file.platform, root: resolved.root, scope: resolved.scope }) : undefined
    })
    return { ...task }
  }

  async apply(ownerId: number, mapId: string, candidateId: string): Promise<ConversationMindmap> {
    const candidate = this.getCandidate(ownerId, mapId)
    if (!candidate || candidate.id !== candidateId) throw new Error('候选不存在或不属于当前窗口')
    if (this.task && !TERMINAL_PHASES.includes(this.task.phase) && this.task.mindmapId === mapId) throw new Error('请等待当前调整完成')
    const key = `${ownerId}:${mapId}`
    if (this.applying.has(key)) throw new Error('正在应用修改')
    this.applying.add(key)
    try {
      const resolved = await this.library.resolveMindmap(mapId)
      if (!resolved || resolved.duplicate) throw new Error('导图不存在，候选已保留')
      const file = resolved.entry
      const mapShape: ConversationMindmap = {
        id: file.id, title: file.title, markdown: file.markdown, platform: file.platform || '',
        sourceRevision: 0, createdAt: file.updatedAt, updatedAt: file.updatedAt,
        source: file.source, fileSync: file.fileSync
      }
      const rebased = this.rebaseCandidate(candidate, mapShape)
      const saved = await this.library.writeMindmap(mapId, rebased.candidateMarkdown, validateMindmapMarkdown(rebased.candidateMarkdown), rebased.baseUpdatedAt, rebased.baseMarkdown)
      this.candidates.get(ownerId)?.delete(mapId)
      this.notesChanged()
      return saved
    } finally { this.applying.delete(key) }
  }

  discard(ownerId: number, mapId: string, candidateId: string): void {
    if (this.applying.has(`${ownerId}:${mapId}`)) throw new Error('正在应用修改，请稍候')
    const candidate = this.getCandidate(ownerId, mapId)
    if (!candidate || candidate.id !== candidateId) throw new Error('候选不存在或不属于当前窗口')
    if (this.ownerId === ownerId && this.task?.mindmapId === mapId) this.cancel(this.task.id, ownerId)
    this.candidates.get(ownerId)?.delete(mapId)
  }

  forgetMap(mapId: string): void {
    if (this.task?.mindmapId === mapId) this.cancel(this.task.id)
    if (this.idle?.mapId === mapId) this.releaseIdle()
    if (this.lastPage?.mapId === mapId) this.lastPage = null
    this.generationSessions.delete(mapId)
    for (const candidates of this.candidates.values()) candidates.delete(mapId)
  }

  forgetOwner(ownerId: number): void {
    if (this.ownerId === ownerId && this.task) {
      this.controller?.abort()
      if (!TERMINAL_PHASES.includes(this.task.phase)) {
        this.task.phase = 'cancelled'
        this.notify({ ...this.task })
      }
      this.releaseIdle()
      this.lastPage = null
    }
    this.candidates.delete(ownerId)
  }

  private async sessionBinding(platformId: string, currentUrl: string): Promise<MindmapGenerationSession> {
    const selectors = await automationService.getPlatformSelectors(platformId)
    const baseUrl = automationService.getPlatformUrl(platformId, selectors)
    try {
      const stable = isConversationUrlForPlatform(platformId, currentUrl, baseUrl)
      return { platformId, ...(stable ? { conversationUrl: new URL(currentUrl).href } : {}) }
    } catch { return { platformId } }
  }

  private async restoreUrl(binding: MindmapGenerationSession): Promise<string | undefined> {
    if (!binding.conversationUrl) return undefined
    const checked = await this.sessionBinding(binding.platformId, binding.conversationUrl)
    if (!checked.conversationUrl) throw new Error('生成会话地址无效，请建立新的生成对话继续修改')
    return checked.conversationUrl
  }

  private change(task: MindmapTask, phase: MindmapTask['phase'], error?: string): void {
    if (this.task?.id !== task.id || task.phase === 'cancelled') return
    task.phase = phase
    task.error = error
    this.notify({ ...task })
  }

  private async run(task: MindmapTask, source: NoteConversation | null, cancelSignal: AbortSignal, additionalRequirements: string, edit?: { base: MindmapCandidate; newSession: boolean; includeSourceContext: boolean; loadContext?: (source: NoteConversation | null) => Promise<MindmapSourceContext> }, material?: MindmapMaterial, generateTarget?: 'global' | string, overwriteMindmap?: { id: string; root: string }): Promise<void> {
    source = await this.hydrateWorkbenchSource(source)
    const key = edit && this.idle ? this.idle.key : sessionKey(task.id)
    const initialized = !!edit && this.idle?.initialized === true
    const ownerId = this.ownerId
    const controller = new AbortController()
    const signal = controller.signal
    const abort = (): void => controller.abort()
    cancelSignal.addEventListener('abort', abort, { once: true })
    let generationTimer: ReturnType<typeof setTimeout> | undefined
    let stage = '准备生成网页'
    let captured: MindmapResponse = { text: '', source: 'empty', editorCount: 0, codeCount: 0, messageCount: 0 }
    let pageBusy: boolean | undefined
    let stable = 0
    const diagnostics = (): string => `阶段：${stage}；来源：${captured.source}；读取 ${captured.text.length} 字符，回复 ${captured.messageCount} 个，编辑器 ${captured.editorCount} 个，代码节点 ${captured.codeCount} 个${edit ? `，修改文档 ${captured.documentCount ?? '未识别'} 份` : ''}；网页生成状态：${pageBusy === undefined ? '未读取' : pageBusy ? '生成中' : '空闲'}；大纲稳定 ${stable} 次`
    try {
      if (cancelSignal.aborted) return
      const binding = edit?.base.generationSession
      const samePlatform = binding?.platformId === task.platform && !edit?.newSession
      const restore = samePlatform && !this.idle ? await this.restoreUrl(binding!) : undefined
      if (signal.aborted || this.task?.id !== task.id) return
      const reused = !!edit && samePlatform && !edit.newSession && (initialized || !!restore)
      let context: MindmapSourceContext | undefined
      if (edit && (!reused || edit.includeSourceContext)) {
        stage = '读取来源主会话上下文'
        context = edit.loadContext ? await waitFor(edit.loadContext(source), 30_000, stage, signal) : { snapshot: source?.snapshot || '', origin: 'snapshot' }
        context = context.origin === 'file' ? context : { ...context, snapshot: normalizeMindmapNewlines(context.snapshot) }
        if (context.origin === 'file') {
          task.contextSource = context.origin
          this.change(task, 'loading')
          if (!context.filePath) throw new Error('来源文件缺失，请重新打开文档后重试')
          await assertFileMaterial(context.filePath)
        } else if (!context.snapshot.trim()) {
          // 独立导图或来源不可获得时降级：没有来源上下文不阻断调整，仅基于导图内容继续。
          context = undefined
        } else {
          task.contextSource = context.origin
          this.change(task, 'loading')
          if (edit.base.candidateMarkdown.length + normalizeMindmapNewlines(additionalRequirements).length + context.snapshot.length > MINDMAP_INPUT_LIMIT) throw new Error('来源上下文、当前导图与修改要求合计超过 60000 字符，请缩小内容；未截断、未发送')
        }
      }
      if (signal.aborted || this.task?.id !== task.id) return
      stage = '准备生成网页'
      const ready = automationService.ensureSessionReady(task.platform, key, restore)
      // 取消可能先于页面创建完成；迟到的加载也必须释放自己的窗口。
      const releaseLateWindow = (): void => {
        if ((signal.aborted || this.task?.id !== task.id || TERMINAL_PHASES.includes(task.phase)) && this.idle?.key !== key) sessionManager.destroySession(key)
      }
      void ready.then(releaseLateWindow, releaseLateWindow)
      const wc = await waitFor(ready, 30_000, stage, signal)
      if (signal.aborted || this.task?.id !== task.id) {
        if (this.idle?.key !== key) sessionManager.destroySession(key)
        return
      }
      this.idle = { key, mapId: task.mindmapId || task.id, platformId: task.platform, initialized }
      this.trackWindow(key)
      wc.setBackgroundThrottling(false)
      const selectors = await waitFor(automationService.getPlatformSelectors(task.platform), 10_000, '读取平台配置', signal)
      const stateScript = generateMindmapPageStateScript(selectors, task.platform)
      const responseScript = generateMindmapResponseScript(selectors, edit ? 'edits' : 'markdown')
      const readyDeadline = Date.now() + 30_000
      while (!signal.aborted) {
        const state = await waitFor(wc.executeJavaScript(stateScript) as Promise<{ ready: boolean; busy: boolean }>, 5_000, '检查网页就绪状态', signal)
        if (state.ready && !state.busy) break
        if (Date.now() > readyDeadline) throw new Error('生成网页未就绪，请打开生成网页检查登录或验证码后重试')
        await delay(500)
      }
      if (signal.aborted) return
      if (edit && samePlatform && (restore || binding?.conversationUrl)) {
        const expected = new URL(restore || binding!.conversationUrl!)
        const actual = new URL(wc.getURL())
        if (actual.origin !== expected.origin || actual.pathname !== expected.pathname || actual.search !== expected.search) throw new Error('生成会话未能恢复，请查看网页或建立新的生成对话继续修改')
      }
      // Only newly created generation sessions require an empty conversation.
      stage = '检查空白对话'
      const baseline = await waitFor(wc.executeJavaScript(generateMindmapResponseScript(selectors, edit ? 'edits' : 'markdown', true)) as Promise<MindmapResponse>, 10_000, stage, signal)
      if (!reused && (baseline.messageCount || baseline.text.trim())) throw new Error('平台未进入空白新对话，请打开生成网页检查后重试')
      if (edit) await this.checkBase(edit.base)
      if (signal.aborted) return
      let attachment: { fileName: string; origin: MindmapSourceContext['origin'] } | undefined
      const fileContext = edit
        ? context?.origin === 'file' ? context : undefined
        : material && isMindmapFileMaterial(material.kind) && material.filePath
          ? { origin: 'file' as const, filePath: material.filePath, fileName: material.fileName }
          : undefined
      if (fileContext) {
        stage = '上传文档附件'
        const filePath = fileContext.filePath
        if (!filePath) throw new Error('文档路径缺失，请重新打开文档后重试')
        await assertFileMaterial(filePath)
        if (this.idle?.key === key) this.idle.pendingAttachment = true
        const uploaded = await automationService.uploadAttachments(task.platform, [filePath], key, signal, { preferDrop: true })
        if (signal.aborted || this.task?.id !== task.id) return
        if (!uploaded.success || !uploaded.data?.fileNames.length) throw new Error(uploaded.error || '文档附件上传失败，未发送请求')
        attachment = { fileName: uploaded.data.fileNames[0], origin: 'file' }
        if (edit) await this.checkBase(edit.base)
      } else {
        const uploadContext = edit
          ? context
          : material
            ? {
              snapshot: material.text || '',
              origin: 'snapshot' as const,
              fileName: material.fileName
            }
            : source ? { snapshot: source.snapshot, origin: 'snapshot' as const, fileName: conversationAttachmentName(source) } : undefined
        if (uploadContext) {
          stage = material
            ? material.kind === 'webpage' ? '上传网页正文附件' : '上传文档附件'
            : '上传完整主会话附件'
          if (this.idle?.key === key) this.idle.pendingAttachment = true
          // 修改对话时附件内容是本轮采集的上下文，文件名也应按这份内容生成，避免沿用旧快照的提问。
          const name = 'fileName' in uploadContext && uploadContext.fileName
            ? uploadContext.fileName
            : source ? conversationAttachmentName({ ...source, snapshot: uploadContext.snapshot }) : '材料.md'
          // 选区来自 PDF/Word/PPT 时，文件名仍带原扩展名；先去掉再统一加 .md，避免 `x.pdf.md`。
          // 对话附件名已按内容生成，不能按任意点号截断（例如标题里含版本号）。
          const base = material || source?.workbench ? attachmentBaseName(name) : name.replace(/\.md$/i, '')
          // 网页正文以 TXT 附件发送，其余文本材料以 Markdown 附件发送；PDF/Word/PPT 的选区也是文本片段，不能沿用原扩展名。
          const extension = material?.kind === 'webpage' ? '.txt' : '.md'
          const uploaded = await automationService.uploadMarkdownContext(task.platform, uploadContext.snapshot, key, signal, base, extension)
          if (signal.aborted || this.task?.id !== task.id) return
          if (!uploaded.success || !uploaded.data) {
            throw new Error(uploaded.error || (material
              ? material.kind === 'webpage' ? '网页正文附件上传失败，未发送请求' : '文档附件上传失败，未发送请求'
              : '主会话附件上传失败，未发送请求'))
          }
          attachment = { ...uploaded.data, origin: uploadContext.origin }
          if (edit) await this.checkBase(edit.base)
        }
      }
      if (signal.aborted) return
      let prompt: string
      if (edit) prompt = buildMindmapEditPrompt(edit.base.candidateMarkdown, additionalRequirements, attachment && { ...attachment, document: !!source?.workbench })
      else {
        if (!attachment) throw new Error(material ? '文档附件缺失，未发送生成请求' : '来源会话附件缺失，未发送生成请求')
        prompt = material
          ? buildDocumentMindmapPrompt(attachment.fileName, material.kind, additionalRequirements)
          : buildMindmapPrompt(attachment.fileName, additionalRequirements)
      }
      stage = '发送生成请求'
      const sent = await waitFor(automationService.executeCommand(task.platform, prompt, key, { attachmentFileName: attachment?.fileName, signal }), 30_000, stage, signal)
      if (signal.aborted) return
      if (!sent.success) throw new Error(sent.error || '发送失败，请检查生成网页')
      if (this.idle?.key === key) { this.idle.initialized = true; this.idle.pendingAttachment = false }
      this.change(task, 'generating')
      let lastOutline = ''
      let lastText = ''
      let idleStable = 0
      let lastMessageId = ''
      // 独立于网页脚本执行的总超时，避免停在 await 时永远无法检查截止时间。
      generationTimer = setTimeout(() => {
        const reason = edit ? '未取得可确认的本轮完整 <mindmap_edits> 或 <mindmap_rewrite> 修改回复' : !captured.text.trim() ? '未抓取到 AI 回复' : !captured.text.includes(MINDMAP_TAGS.begin) ? '抓取结果缺少 <mindmap> 开始标签' : !captured.text.includes(MINDMAP_TAGS.end) ? '抓取结果缺少 </mindmap> 闭合标签' : '未取得稳定且可解析的完整大纲'
        this.change(task, 'error', `生成超时：${reason}（${diagnostics()}）。请打开生成网页查看；不会自动重发`)
        controller.abort()
      }, 180_000)
      while (!signal.aborted) {
        stage = '等待读取回复'
        await delay(1500)
        if (signal.aborted) return
        if (wc.isDestroyed()) throw new Error('生成网页已关闭，请重新生成')
        stage = '读取网页回复'
        captured = await waitFor(wc.executeJavaScript(responseScript) as Promise<MindmapResponse>, 10_000, stage, signal)
        const newReply = !!captured.messageId && captured.messageId !== baseline.messageId && (baseline.messageCount === 0 || (captured.messageId.startsWith('stable:') && !baseline.messageIds?.includes(captured.messageId)) || (captured.baselineConnected && captured.messageCount > baseline.messageCount))
        if (!newReply) { stable = 0; continue }
        if (edit) {
          const state = await waitFor(wc.executeJavaScript(stateScript) as Promise<{ busy: boolean }>, 5_000, '读取生成状态', signal)
          pageBusy = state.busy
          stable = !state.busy && captured.text === lastText && captured.messageId === lastMessageId ? stable + 1 : 0
          lastText = captured.text; lastMessageId = captured.messageId || ''
          if (stable < 2) continue
          if (captured.source === 'virtual-dom') throw new Error('无法读取本轮代码框完整文档')
          if ((captured.documentCount ?? captured.editorCount + captured.codeCount) > 1) throw new Error('本轮回复包含多份不同的修改标签结果，无法确定应应用哪一份')
          stage = '校验回复格式'
          if (captured.formatError) throw new Error(captured.formatError)
          if (!captured.text.trim()) throw new Error('未读取到本轮修改回复正文，请打开生成网页检查回复内容')
          stage = '校验修改标签'
          let markdown: string
          try {
            const parsed = parseMindmapModifyResponse(captured.text)
            stage = parsed.kind === 'edits' ? '校验精确替换' : '生成覆写候选'
            markdown = parsed.kind === 'edits' ? applyMindmapTextEdits(edit.base.candidateMarkdown, parsed.edits) : parsed.markdown
          } catch (error) {
            // Give a briefly idle/partially rendered reply another read before declaring failure.
            if (stable < 4) continue
            throw error
          }
          if (signal.aborted || this.task?.id !== task.id) return
          const generatedBinding = await this.sessionBinding(task.platform, wc.getURL())
          if (signal.aborted || this.task?.id !== task.id) return
          // 生成会话绑定不再持久化到导图（文件即权威，绑定是进程内过程状态），
          // 成功回复后只需校验导图当前版本与基准一致，候选/基准沿用原版本戳。
          const latestResolved = await this.library.resolveMindmap(edit.base.mindmapId)
          if (!latestResolved) throw new Error('导图已删除')
          const latest = latestResolved.entry
          if (latest.updatedAt === edit.base.baseUpdatedAt && normalizeMindmapNewlines(latest.markdown) === edit.base.baseMarkdown && latest.title === edit.base.baseTitle) {
            // 基准未变：无需写回，版本戳沿用。
          }
          if (signal.aborted || this.task?.id !== task.id) return
          if (markdown === edit.base.candidateMarkdown) {
            task.outcome = 'unchanged'
            const previous = this.candidates.get(ownerId)?.get(edit.base.mindmapId)
            if (previous) this.candidates.get(ownerId)?.set(previous.mindmapId, { ...previous, baseUpdatedAt: edit.base.baseUpdatedAt, generationSession: generatedBinding })
          } else {
            const candidate: MindmapCandidate = { ...edit.base, id: randomUUID(), candidateMarkdown: markdown, generationSession: generatedBinding }
            const owned = this.candidates.get(ownerId) || new Map<string, MindmapCandidate>()
            owned.set(candidate.mindmapId, candidate)
            this.candidates.set(ownerId, owned)
            task.candidateId = candidate.id
            task.outcome = 'candidate'
          }
          this.change(task, 'done')
          return
        }
        stage = '解析大纲'
        let outline = inspectMindmapOutline(captured.text)
        // 同一条回复的原文和还原结果逐一验证，不能因首个带标签的片段无效而提前失败。
        for (const candidate of captured.candidates || []) {
          if (candidate.source === 'virtual-dom') continue
          const inspected = inspectMindmapOutline(candidate.text)
          if (inspected.status !== 'ready') continue
          captured = { ...captured, text: candidate.text, source: candidate.source }
          outline = inspected
          break
        }
        const response = captured.text
        if (captured.source === 'virtual-dom' || outline.status !== 'ready') {
          stable = 0; lastOutline = ''
          stage = '读取网页生成状态'
          const state = await waitFor(wc.executeJavaScript(stateScript) as Promise<{ busy: boolean }>, 5_000, stage, signal)
          pageBusy = state.busy
          idleStable = response.trim() && !state.busy && response === lastText ? idleStable + 1 : 0
          lastText = response
          if (idleStable >= 2) {
            if (captured.source === 'virtual-dom') throw new Error('检测到虚拟代码框，但无法读取完整文档；可见行不能作为完整大纲保存')
            if (outline.status === 'invalid') throw new Error(`AI 已结束输出，但大纲无法解析：${outline.error}`)
          }
          continue
        }
        // 闭合且可解析的大纲是完成依据；只比较大纲，网页其他文本和忙碌标记不能否决它。
        stable = outline.markdown === lastOutline ? stable + 1 : 0
        lastOutline = outline.markdown
        stage = '等待完整大纲稳定'
        if (stable < 2) continue
        if (signal.aborted) return
        clearTimeout(generationTimer)
        generationTimer = undefined
        stage = '保存导图'
        this.change(task, 'saving')
        // 归属由材料来源天然决定：有来源记录走 addMindmap（会话 → 全局库 / 文档 → vault）；
        // 材料直达（无会话记录）按 target 直接落文件，不建伪会话记录。
        // 空白导图接管适用于全部来源类型：先复检目标仍真空白（生成期间用户可能已手工编辑），
        // 复检失败退化为新图（新 id），绝不销毁手工内容。
        let effectiveOverwrite: { id: string; root: string } | undefined
        if (overwriteMindmap) {
          const overwriteTarget = await this.notes.readMindmapById(overwriteMindmap.root, overwriteMindmap.id)
          if (overwriteTarget && !overwriteTarget.duplicate && isBlankMindmapContent(overwriteTarget.file.body)) {
            effectiveOverwrite = overwriteMindmap
          }
        }
        let savedMapId: string
        if (source?.id) {
          const saved = await this.notes.addMindmap(source, outline.markdown, task.platform, undefined, material?.scope, effectiveOverwrite)
          task.conversationId = saved.conversationId
          savedMapId = saved.mindmap.id
        } else if (effectiveOverwrite) {
          // 空白导图选来源生成：生成结果接管空白图（同根就地覆盖 / 跨根等效移动），
          // id 与面板上的打开状态延续，不产生孤儿空白文件。归属仍由来源天然决定
          // （文档 → 文档所在 vault / 会话 → 全局库），空白图原位置只影响是否跨根。
          const title = outline.markdown.match(/^#\s+(.+)$/m)?.[1] || '未命名导图'
          const documentPath = material?.workspaceRoot && material.relativePath ? material.relativePath : ''
          const targetRoot = generateTarget && generateTarget !== 'global' ? generateTarget : this.library.globalRoot()
          await this.notes.placeGeneratedMindmap(targetRoot, {
            id: effectiveOverwrite.id,
            source: documentPath,
            title,
            markdown: outline.markdown,
            updatedAt: Date.now(),
            platform: documentPath ? undefined : task.platform
          }, effectiveOverwrite.root)
          savedMapId = effectiveOverwrite.id
        } else {
          const title = outline.markdown.match(/^#\s+(.+)$/m)?.[1] || '未命名导图'
          // 材料带工作区绑定即文档来源（markdown/pdf/word/ppt 同规则）：
          // source 记文档相对路径，文档导图不写 platform；其余材料记生成平台。
          const documentPath = material?.workspaceRoot && material.relativePath ? material.relativePath : ''
          const entry = await this.library.createMindmap(generateTarget || 'global', {
            title,
            markdown: outline.markdown,
            source: documentPath,
            platform: documentPath ? undefined : task.platform
          })
          savedMapId = entry.id
        }
        task.mindmapId = savedMapId
        this.notesChanged()
        if (signal.aborted || this.task?.id !== task.id) return
        this.change(task, 'done')
        this.idle = { key, mapId: savedMapId, platformId: task.platform, initialized: true }
        return
      }
    } catch (error) {
      if (!signal.aborted && this.task?.id === task.id) {
        // 初始加载失败时窗口可能已经创建，仍须纳入失败后的查看和释放逻辑。
        if (!this.idle && sessionManager.getSession(key)) {
          this.idle = { key, mapId: task.mindmapId || task.id, platformId: task.platform, initialized }
          this.trackWindow(key)
        }
        this.change(task, 'error', `${error instanceof Error ? error.message : '生成未完成'}（${diagnostics()}）。请打开生成网页查看；不会自动重发`)
      }
    } finally {
      clearTimeout(generationTimer)
      cancelSignal.removeEventListener('abort', abort)
      if (cancelSignal.aborted && this.idle?.key !== key) sessionManager.destroySession(key)
      await this.retainTerminalPage(task, key)
    }
  }

  cancel(id: string, ownerId?: number): void {
    if (ownerId !== undefined && ownerId !== this.ownerId) throw new Error('任务不属于当前窗口')
    if (this.task?.id !== id || TERMINAL_PHASES.includes(this.task.phase)) return
    if (this.task.phase === 'saving') throw new Error('正在保存，请稍候')
    this.controller?.abort()
    this.task.phase = 'cancelled'
    this.notify({ ...this.task })
    const window = this.idle ? sessionManager.getSession(this.idle.key) : undefined
    if (window && this.idle) {
      // 取消后立即释放也保留地址候选；重新打开前由 restoreUrl 严格校验。
      const binding = { platformId: this.task.platform, conversationUrl: window.webContents.getURL() }
      this.lastPage = { taskId: id, key: this.idle.key, mapId: this.idle.mapId, initialized: this.idle.initialized, binding }
      this.generationSessions.set(this.idle.mapId, binding)
    }
    // 未提交附件时，即使预览可见也销毁，阻止迟到的脚本提交；其他取消只释放隐藏网页。
    if (this.idle?.pendingAttachment || !window?.isVisible()) this.releaseIdle()
    else void this.retainTerminalPage(this.task, this.idle!.key)
  }

  async show(id: string, owner: BrowserWindow | null): Promise<void> {
    if (owner?.webContents.id !== this.ownerId) throw new Error('任务不属于当前窗口')
    if (this.task?.id !== id) throw new Error('任务不存在')
    const task = this.task
    let key = this.idle?.key || sessionKey(id)
    let window = sessionManager.getSession(key)
    if (!window) {
      const page = this.lastPage
      if (page?.taskId !== id) throw new Error('生成网页已释放，未取得可恢复的会话地址，请重新生成或建立新会话')
      const url = await this.restoreUrl(page.binding)
      if (!url) throw new Error('生成网页已释放，原会话没有可恢复地址，请建立新的生成对话继续修改')
      if (this.task?.id !== id || !owner || owner.isDestroyed()) throw new Error('任务已切换或所属窗口已关闭')
      key = page.key
      // 仅恢复网页供查看，不重新注入或提交生成请求。
      window = sessionManager.getOrCreateSession(key, url)
      this.idle = { key, mapId: page.mapId, platformId: page.binding.platformId, initialized: page.initialized }
      this.generationSessions.set(page.mapId, page.binding)
      this.trackWindow(key)
      window.webContents.setBackgroundThrottling(true)
    }
    this.clearIdleTimer()
    showBackgroundPreview(window, owner, () => this.idle?.key !== key || !this.task || TERMINAL_PHASES.includes(this.task.phase))
    if (TERMINAL_PHASES.includes(task.phase)) window.webContents.setBackgroundThrottling(true)
  }

  shutdown(): void {
    this.controller?.abort()
    this.releaseIdle()
    this.lastPage = null
    if (this.task) sessionManager.destroySession(sessionKey(this.task.id))
    this.candidates.clear()
    this.generationSessions.clear()
  }
}
