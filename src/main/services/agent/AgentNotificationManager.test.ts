import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, Notification, NotificationConstructorOptions, WebContents } from 'electron'
import { AgentNotificationManager } from './AgentNotificationManager'

interface FakeNotification {
  options: NotificationConstructorOptions
  handlers: Record<string, Array<() => void>>
  show: ReturnType<typeof vi.fn>
  on: (event: string, listener: () => void) => void
  emit: (event: string) => void
}

function createFakeStore(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  return {
    get: (key: string) => data.get(key),
    set: (key: string, value: unknown) => {
      data.set(key, value)
    }
  }
}

function createFakeHarness(opts?: {
  initialStore?: Record<string, unknown>
  supported?: boolean
  winVisible?: boolean
  winFocused?: boolean
  winDestroyed?: boolean
  activeTitle?: string
  liveTitle?: string
}) {
  const store = createFakeStore(opts?.initialStore)
  const wcSend = vi.fn()
  const wc = {
    isDestroyed: () => false,
    send: wcSend
  } as unknown as WebContents
  const win = {
    isDestroyed: () => opts?.winDestroyed ?? false,
    isVisible: () => opts?.winVisible ?? false,
    isFocused: () => opts?.winFocused ?? false,
    webContents: wc
  } as unknown as BrowserWindow

  const notifications: FakeNotification[] = []
  const focusWindow = vi.fn()

  const manager = new AgentNotificationManager({
    store,
    getWebContents: () => wc,
    focusWindow,
    getActiveSessionTitle: () => opts?.activeTitle,
    resolveLiveSessionTitle: () => opts?.liveTitle ?? '新会话',
    extractTextParts: (content) => (typeof content === 'string' ? content : ''),
    isNotificationSupported: () => opts?.supported ?? true,
    windowFromWebContents: () => win,
    createNotification: (options) => {
      const handlers: Record<string, Array<() => void>> = {}
      const fake: FakeNotification = {
        options,
        handlers,
        show: vi.fn(),
        on: (event, listener) => {
          handlers[event] ??= []
          handlers[event].push(listener)
        },
        emit: (event) => {
          for (const fn of handlers[event] ?? []) fn()
        }
      }
      notifications.push(fake)
      return fake as unknown as Notification
    }
  })

  return { manager, notifications, wcSend, focusWindow, win }
}

describe('AgentNotificationManager', () => {
  it('defaults notify config to enabled and persists toggle updates', () => {
    const { manager } = createFakeHarness()
    expect(manager.getNotifyConfig()).toEqual({ enabled: true })
    expect(manager.setNotifyEnabled(false)).toEqual({ enabled: false })
    expect(manager.getNotifyConfig()).toEqual({ enabled: false })
    expect(manager.setNotifyEnabled(true)).toEqual({ enabled: true })
  })

  it('tracks unread ids idempotently and emits unread-changed only on transitions', () => {
    const { manager, wcSend } = createFakeHarness()
    manager.markUnread('s1')
    manager.markUnread('s1')
    expect(manager.listUnreadSessionIds()).toEqual(['s1'])
    expect(wcSend).toHaveBeenCalledTimes(1)
    expect(wcSend).toHaveBeenCalledWith('agent:unread-changed', { ids: ['s1'] })

    manager.clearUnread('missing')
    expect(wcSend).toHaveBeenCalledTimes(1)

    manager.clearUnread('s1')
    manager.clearUnread('s1')
    expect(manager.listUnreadSessionIds()).toEqual([])
    expect(wcSend).toHaveBeenCalledTimes(2)
    expect(wcSend).toHaveBeenLastCalledWith('agent:unread-changed', { ids: [] })
  })

  it('collapses whitespace and truncates snippet at 120 chars', () => {
    const { manager } = createFakeHarness()
    expect(manager.notifySnippet('  hello\n\tworld  ')).toBe('hello world')
    const long = 'a'.repeat(130)
    expect(manager.notifySnippet(long)).toBe(`${'a'.repeat(120)}…`)
  })

  it('suppresses notification when window is visible and focused, and respects disabled/unsupported flags', () => {
    const focused = createFakeHarness({ winVisible: true, winFocused: true })
    focused.manager.maybeNotifyRunFailed('s1', 'boom')
    expect(focused.notifications).toHaveLength(0)
    expect(focused.manager.listUnreadSessionIds()).toEqual(['s1'])

    const disabled = createFakeHarness({ initialStore: { agent_notify_config: { enabled: false } } })
    disabled.manager.maybeNotifyRunFailed('s2', 'boom')
    expect(disabled.notifications).toHaveLength(0)
    expect(disabled.manager.listUnreadSessionIds()).toEqual(['s2'])

    const unsupported = createFakeHarness({ supported: false })
    unsupported.manager.maybeNotifyRunFailed('s3', 'boom')
    expect(unsupported.notifications).toHaveLength(0)
  })

  it('retains live notification until close and focuses + deep-links on click', () => {
    const { manager, notifications, focusWindow, wcSend, win } = createFakeHarness({
      winVisible: true,
      winFocused: false,
      activeTitle: '任务 A'
    })
    manager.maybeNotifyRunFailed('sess-1', 'network error')
    expect(notifications).toHaveLength(1)
    expect(manager.getLiveNotificationCount()).toBe(1)
    expect(notifications[0].show).toHaveBeenCalledTimes(1)
    expect(notifications[0].options).toMatchObject({
      title: 'Agent 任务出错',
      body: '任务 A\nnetwork error',
      silent: false
    })

    notifications[0].emit('click')
    expect(focusWindow).toHaveBeenCalledWith(win)
    expect(wcSend).toHaveBeenCalledWith('agent:open-session', { sessionId: 'sess-1' })

    notifications[0].emit('close')
    expect(manager.getLiveNotificationCount()).toBe(0)
  })

  it('uses distinct title sources for maybeNotifyRunFailed vs maybeNotifyApprovalRequired', () => {
    const { manager, notifications } = createFakeHarness({
      activeTitle: undefined,
      liveTitle: '兜底标题'
    })

    manager.maybeNotifyRunFailed('s1', 'preflight failed')
    manager.maybeNotifyApprovalRequired({
      sessionId: 's1',
      reason: 'shell command',
      narration: { headline: '执行构建命令' }
    })

    expect(notifications).toHaveLength(2)
    expect(notifications[0].options.body).toBe('新会话\npreflight failed')
    expect(notifications[1].options.body).toBe('兜底标题\n执行构建命令')
  })

  it('skips aborted or disposed sessions on settle and picks last assistant text', () => {
    const { manager, notifications } = createFakeHarness()
    manager.maybeNotifyRunSettled(
      's1',
      {
        title: '完成任务',
        session: { agent: { state: { messages: [{ role: 'assistant', content: 'done!' }] } } }
      },
      true
    )
    manager.maybeNotifyRunSettled('s2', { title: '已释放' }, false)
    expect(manager.listUnreadSessionIds()).toEqual([])
    expect(notifications).toHaveLength(0)

    manager.maybeNotifyRunSettled(
      's3',
      {
        title: '完成任务',
        session: {
          agent: {
            state: {
              messages: [
                { role: 'assistant', content: 'old' },
                { role: 'user', content: 'hi' },
                { role: 'assistant', content: 'final reply' }
              ]
            }
          }
        }
      },
      false
    )
    expect(manager.listUnreadSessionIds()).toEqual(['s3'])
    expect(notifications[0].options).toMatchObject({
      title: 'Agent 任务完成',
      body: '完成任务\nfinal reply'
    })
  })
})
