import { useEffect, useState } from 'react'
import { useAppStore } from '../../../store/appStore'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import { AppIcon } from '../../icons/AppIcon'

const NAMING_SETTINGS_ANCHOR = 'settings-section-agent-sessions'

interface AgentSessionNamingActionProps {
  open: boolean
  sessionId: string
  onCloseModal: () => void
}

/** RenameModal footer action for Agent session naming and filling untitled sessions. */
export function AgentSessionNamingAction({
  open,
  sessionId,
  onCloseModal
}: AgentSessionNamingActionProps): JSX.Element {
  const openSettings = useAppStore((s) => s.openSettings)
  const sessions = useAgentSessionStore((s) => s.sessions)
  const fetchSessions = useAgentSessionStore((s) => s.fetchSessions)
  const [modelState, setModelState] = useState<'loading' | 'unset' | 'available' | 'unavailable'>('loading')
  const [menuOpen, setMenuOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [resultMessage, setResultMessage] = useState('')

  useEffect(() => {
    if (!open) return
    let current = true
    setModelState('loading')
    setResultMessage('')
    void Promise.all([window.api.agentGetSessionNamingConfig(), fetchSessions()]).then(([res]) => {
      if (!current) return
      if (!res.success || !res.data?.modelOverride) {
        setModelState('unset')
      } else {
        setModelState(res.data.modelAvailable === false ? 'unavailable' : 'available')
      }
    }).catch(() => {
      if (current) setModelState('unset')
    })
    return () => { current = false }
  }, [open, fetchSessions])

  const untitledCount = sessions.filter((session) =>
    session.id !== sessionId &&
    !session.name?.trim() &&
    Boolean(session.title.trim()) &&
    session.title.trim() !== '新会话'
  ).length

  const goToSettings = (): void => {
    setMenuOpen(false)
    onCloseModal()
    openSettings('agent', NAMING_SETTINGS_ANCHOR)
  }

  const nameUntitledSessions = async (): Promise<void> => {
    if (busy || untitledCount === 0) return
    setBusy(true)
    setMenuOpen(false)
    setResultMessage('')
    try {
      const res = await window.api.agentNameUntitledSessions(sessionId)
      if (!res.success || !res.data) {
        setResultMessage(res.error || '自动命名失败')
        return
      }
      await fetchSessions()
      const { renamed, failed, skipped } = res.data
      const extras = [failed > 0 ? failed + ' 个失败' : '', skipped > 0 ? skipped + ' 个跳过' : '']
        .filter(Boolean)
        .join('，')
      setResultMessage('已命名 ' + renamed + ' 个' + (extras ? '，' + extras : ''))
    } catch (error) {
      setResultMessage(error instanceof Error ? error.message : '自动命名失败')
    } finally {
      setBusy(false)
    }
  }

  if (modelState !== 'available') {
    const loading = modelState === 'loading'
    return (
      <button
        type="button"
        onClick={goToSettings}
        className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-primary/20 bg-primary-fill/5 px-3 text-label font-medium text-primary transition-colors hover:bg-primary-fill/10"
        title={loading ? '设置或检查会话命名模型' : '前往设置会话命名模型'}
      >
        <AppIcon name="settings" size={14} />
        {modelState === 'unavailable' ? '模型不可用 · 前往设置' : '设置命名模型'}
      </button>
    )
  }

  return (
    <div className="relative flex min-w-0 items-center gap-2">
      <button
        type="button"
        onClick={() => setMenuOpen((value) => !value)}
        disabled={busy}
        className="flex h-9 shrink-0 items-center gap-1 rounded-lg px-2.5 text-label text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary disabled:opacity-60 dark:hover:bg-white/10"
      >
        <AppIcon name="auto_awesome" size={15} />
        {busy ? '正在命名…' : '自动命名'}
        {!busy && <AppIcon name="expand_more" size={14} />}
      </button>
      {resultMessage && (
        <span className="max-w-40 truncate text-caption text-text-secondary" title={resultMessage} role="status">
          {resultMessage}
        </span>
      )}
      {menuOpen && (
        <div className="absolute bottom-full left-0 z-popover mb-1 min-w-56 rounded-xl border border-white/80 bg-white/95 p-1 shadow-lg backdrop-blur-md dark:border-white/10 dark:bg-neutral-800/95">
          <button
            type="button"
            onClick={() => void nameUntitledSessions()}
            disabled={untitledCount === 0}
            className="flex w-full items-center justify-between gap-4 rounded-lg px-2.5 py-2 text-left text-label text-text-primary transition-colors hover:bg-black/5 disabled:cursor-default disabled:text-text-secondary disabled:hover:bg-transparent dark:hover:bg-white/10"
          >
            <span>{untitledCount ? '补齐未命名对话' : '没有未命名对话'}</span>
            {untitledCount > 0 && <span className="text-caption text-text-secondary">{untitledCount}</span>}
          </button>
          <div className="my-1 border-t border-black/5 dark:border-white/10" />
          <button
            type="button"
            onClick={goToSettings}
            className="flex w-full items-center rounded-lg px-2.5 py-2 text-left text-label text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
          >
            命名模型设置
          </button>
        </div>
      )}
    </div>
  )
}
