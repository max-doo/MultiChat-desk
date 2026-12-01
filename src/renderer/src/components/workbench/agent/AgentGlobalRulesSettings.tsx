import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentIpcApi } from '../../../types/agent'
import { AppIcon } from '../../icons/AppIcon'
import { Button } from '../../ui/FormControls'

function getAgentApi(): AgentIpcApi {
  return window.api as unknown as AgentIpcApi
}

type LoadState = 'loading' | 'ready' | 'error'

/**
 * 全局规则编辑器：读写 agentDir/AGENTS.md。
 * 该文件由 pi 内核注入到所有会话的系统上下文，与项目内 AGENTS.md 叠加生效；
 * 清空内容时主进程会删除文件而不是保留空文件。
 */
export function AgentGlobalRulesSettings({ compact = false }: { compact?: boolean } = {}): JSX.Element {
  const [state, setState] = useState<LoadState>('loading')
  const [rulesPath, setRulesPath] = useState('')
  const [initialContent, setInitialContent] = useState('')
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedTick, setSavedTick] = useState(false)
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setState('loading')
    setError(null)
    try {
      const res = await getAgentApi().agentGetGlobalRules()
      if (res.success && res.data) {
        setRulesPath(res.data.path)
        setInitialContent(res.data.content)
        setDraft(res.data.content)
        setState('ready')
      } else {
        setError(res.error ?? '读取全局规则失败')
        setState('error')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setState('error')
    }
  }, [])

  useEffect(() => {
    void load()
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    }
  }, [load])

  const dirty = draft !== initialContent

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    setSavedTick(false)
    try {
      const res = await getAgentApi().agentSetGlobalRules(draft)
      if (res.success) {
        setInitialContent(draft)
        setSavedTick(true)
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
        savedTimerRef.current = setTimeout(() => setSavedTick(false), 2000)
      } else {
        setError(res.error ?? '保存全局规则失败')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <div className="mb-2 flex items-center gap-2 text-body font-medium text-text-primary">
        <AppIcon name="edit_note" size={16} className="text-primary" />
        <span>全局规则</span>
      </div>
      {state === 'loading' ? (
        <div className="px-1 py-2 text-caption text-text-secondary">加载中…</div>
      ) : state === 'error' ? (
        <div className="flex items-center gap-3 px-1 py-2">
          <span className="text-caption text-rose-600 dark:text-rose-400">{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="text-caption font-medium text-primary hover:underline"
          >
            重试
          </button>
        </div>
      ) : (
        <>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
            placeholder={'# 适用于所有 Agent 会话的规则\n# 与项目内 AGENTS.md 叠加生效'}
            className={`w-full resize-y rounded-lg border border-white/70 bg-white/55 px-3 py-2.5 font-mono text-label leading-relaxed text-text-primary placeholder:text-text-secondary/50 focus:border-primary/40 focus:outline-none dark:border-white/10 dark:bg-white/5 ${
              compact ? 'min-h-32' : 'min-h-52'
            }`}
          />
          <div className="mt-1.5 flex items-center gap-2 px-1">
            <span className="min-w-0 flex-1 truncate font-mono text-caption text-text-secondary/70" title={rulesPath}>
              {rulesPath}
            </span>
            {error && <span className="shrink-0 text-caption text-rose-600 dark:text-rose-400">{error}</span>}
            {savedTick && !error && (
              <span className="shrink-0 text-caption text-emerald-600 dark:text-emerald-400">已保存</span>
            )}
            <Button
              variant="primary"
              onClick={() => void handleSave()}
              disabled={!dirty || saving}
              className="shrink-0 px-3.5 text-label"
            >
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
