import type { BrowserWindow, Notification, NotificationConstructorOptions, WebContents } from 'electron'

/** 完成系统通知开关（默认开启）。 */
const NOTIFY_CONFIG_STORE_KEY = 'agent_notify_config'

/** 通知正文片段上限：Windows Toast 正文过长的部分会被系统截断，提前按行收敛。 */
const NOTIFY_SNIPPET_MAX = 120

export interface NotifyRunSettledSession {
  session?: {
    agent: {
      state: {
        messages: readonly unknown[]
      }
    }
  }
  title?: string
  runLastErrorMessage?: string
}

export interface NotifyApprovalRequest {
  sessionId: string
  reason?: string
  narration?: { headline?: string }
}

export interface AgentNotificationManagerDeps {
  store: { get: (key: string) => unknown; set: (key: string, value: unknown) => void }
  getWebContents: () => WebContents | null
  /** 强制聚焦窗口（生产传入 showAndFocusWindow，避免静态依赖 webviewManager）。 */
  focusWindow: (win: BrowserWindow) => void
  /** 仅读取活跃会话缓存标题（供 maybeNotifyRunFailed，不走完整兜底链）。 */
  getActiveSessionTitle: (sessionId: string) => string | undefined
  /** 完整活跃会话标题解析（供 maybeNotifyApprovalRequired；无活跃会话时返回 '新会话'）。 */
  resolveLiveSessionTitle: (sessionId: string) => string
  extractTextParts: (content: unknown) => string
  isNotificationSupported?: () => boolean
  createNotification?: (options: NotificationConstructorOptions) => Notification
  windowFromWebContents?: (wc: WebContents) => BrowserWindow | null
}

/**
 * Agent 完成/出错/审批系统通知与内存态未读红点管理器。
 * 全部 Electron 运行时能力通过 deps 注入，保持零 Electron 静态依赖以支持 Node 单测。
 */
export class AgentNotificationManager {
  private readonly unreadSessionIds = new Set<string>()
  /** 存活中的系统通知引用集：防止 GC 提前回收导致 toast 点击回调丢失。 */
  private readonly liveNotifications = new Set<Notification>()

  constructor(private readonly deps: AgentNotificationManagerDeps) {}

  public getNotifyConfig(): { enabled: boolean } {
    const stored = this.deps.store.get(NOTIFY_CONFIG_STORE_KEY) as { enabled?: boolean } | undefined
    return { enabled: stored?.enabled !== false }
  }

  public setNotifyEnabled(enabled: boolean): { enabled: boolean } {
    this.deps.store.set(NOTIFY_CONFIG_STORE_KEY, { enabled })
    return { enabled }
  }

  public listUnreadSessionIds(): string[] {
    return [...this.unreadSessionIds]
  }

  public markUnread(sessionId: string): void {
    if (this.unreadSessionIds.has(sessionId)) return
    this.unreadSessionIds.add(sessionId)
    this.emitUnreadChanged()
  }

  /** 渲染层确认会话进入视野（点开/恢复/已展示且 settle 到达）后回报清除。 */
  public clearUnread(sessionId: string): void {
    if (!this.unreadSessionIds.delete(sessionId)) return
    this.emitUnreadChanged()
  }

  private emitUnreadChanged(): void {
    const wc = this.deps.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:unread-changed', { ids: this.listUnreadSessionIds() })
    }
  }

  public notifySnippet(text: string): string {
    const collapsed = text.replace(/\s+/g, ' ').trim()
    return collapsed.length > NOTIFY_SNIPPET_MAX
      ? `${collapsed.slice(0, NOTIFY_SNIPPET_MAX)}…`
      : collapsed
  }

  private showSystemNotification(title: string, body: string, sessionId?: string): void {
    if (!this.getNotifyConfig().enabled) return
    if (this.deps.isNotificationSupported && !this.deps.isNotificationSupported()) return
    if (!this.deps.createNotification || !this.deps.windowFromWebContents) return

    const wc = this.deps.getWebContents()
    const win = wc ? this.deps.windowFromWebContents(wc) : null
    // 窗口在前台时用户正看着应用，系统通知是噪音；后台挂起/最小化才是需要提醒的场景。
    if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) return

    const notification = this.deps.createNotification({ title, body, silent: false })
    // 持有引用直到关闭：通知对象若被 GC，Windows Toast 的 click 回调可能不触发。
    this.liveNotifications.add(notification)
    notification.on('close', () => {
      this.liveNotifications.delete(notification)
    })
    notification.on('click', () => {
      // 点击时重新解析主窗口：toast 可能在通知中心滞留较久，
      // 创建时捕获的窗口引用届时未必还是当前实例。
      const liveWc = this.deps.getWebContents()
      const target = liveWc ? this.deps.windowFromWebContents!(liveWc) : null
      if (!target) return
      // Windows 后台/隐藏窗口裸 focus 会被 SetForegroundWindow 限制拦截，
      // 走项目统一的强制聚焦路径（临时置顶后恢复）。
      this.deps.focusWindow(target)
      // 深链：让渲染层把对应会话直接打开（含跨工作区恢复逻辑），
      // 点击通知的意图明确是"去看这条会话"。
      if (sessionId && !target.webContents.isDestroyed()) {
        target.webContents.send('agent:open-session', { sessionId })
      }
    })
    notification.show()
  }

  /**
   * run 干净收尾（agent_settled，含自动重试/压缩链全部结束）后的完成/出错提醒。
   * 用户主动停止（abort/中断式 steer 的内部 abort 同样置 aborted）不算任务完成，
   * 不打扰用户。出错以本 run 最后一条 error 消息为准——中间失败重试成功会被
   * 后续 stop 覆盖语义（agent_start 清零）。
   */
  public maybeNotifyRunSettled(
    sessionId: string,
    active: NotifyRunSettledSession,
    aborted: boolean
  ): void {
    if (aborted) return
    // 会话删除/淘汰的级联 abort 之外，session 已 dispose 时 messages 不可读，防御性跳过。
    if (!active.session) return
    // 未读标记先于通知判定：无论窗口是否在前台、通知开关如何，完成且未被查看
    // 的会话都需要蓝点；前台且正被查看的场景由渲染层随后回报清除。
    this.markUnread(sessionId)
    const title = active.title?.trim() || '新会话'
    const lastError = active.runLastErrorMessage
    if (lastError) {
      this.showSystemNotification(
        'Agent 任务出错',
        `${title}\n${this.notifySnippet(lastError)}`,
        sessionId
      )
      return
    }
    let finalText = ''
    const messages = active.session.agent.state.messages
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i] as { role?: string; content?: unknown }
      if (msg.role !== 'assistant') continue
      finalText = this.deps.extractTextParts(msg.content).trim()
      break
    }
    const body = finalText ? `${title}\n${this.notifySnippet(finalText)}` : title
    this.showSystemNotification('Agent 任务完成', body, sessionId)
  }

  /** preflight 同步失败（无 run 产生，agent_settled 不会到达）的出错提醒。 */
  public maybeNotifyRunFailed(sessionId: string, errorText: string): void {
    this.markUnread(sessionId)
    const title = this.deps.getActiveSessionTitle(sessionId)?.trim() || '新会话'
    this.showSystemNotification(
      'Agent 任务出错',
      `${title}\n${this.notifySnippet(errorText)}`,
      sessionId
    )
  }

  /** 窗口失焦时，对需要人工确认的操作发送桌面通知，点击可深链直达目标会话。 */
  public maybeNotifyApprovalRequired(req: NotifyApprovalRequest): void {
    const title = this.deps.resolveLiveSessionTitle(req.sessionId)
    const summary = req.narration?.headline || req.reason || '有操作需要你确认'
    this.showSystemNotification(
      'Agent 需要你的确认',
      `${title}\n${this.notifySnippet(summary)}`,
      req.sessionId
    )
  }

  /** 测试检查点：当前存活引用数。 */
  public getLiveNotificationCount(): number {
    return this.liveNotifications.size
  }
}
