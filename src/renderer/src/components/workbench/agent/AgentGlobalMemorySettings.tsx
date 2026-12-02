import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentGlobalMemoryEntry } from '../../../../../shared/types/agentRuntime'
import type { AgentIpcApi } from '../../../types/agent'
import { AppIcon } from '../../icons/AppIcon'
import { Button } from '../../ui/FormControls'

function getAgentApi(): AgentIpcApi {
  return window.api as unknown as AgentIpcApi
}

type LoadState = 'loading' | 'ready' | 'error'

interface MemoryState {
  preamble: string
  entries: AgentGlobalMemoryEntry[]
}

function serializeMemoryState(state: MemoryState): string {
  return JSON.stringify(state)
}

export function AgentGlobalMemorySettings(): JSX.Element {
  const [state, setState] = useState<LoadState>('loading')
  const [memoryPath, setMemoryPath] = useState('')
  const [initialState, setInitialState] = useState<MemoryState>({ preamble: '', entries: [] })
  const [draft, setDraft] = useState<MemoryState>({ preamble: '', entries: [] })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedTick, setSavedTick] = useState(false)
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [editingIndex, setEditingIndex] = useState<number | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setState('loading')
    setError(null)
    try {
      const res = await getAgentApi().agentGetGlobalMemory()
      if (res.success && res.data) {
        const next = { preamble: res.data.preamble, entries: res.data.entries }
        setMemoryPath(res.data.path)
        setInitialState(next)
        setDraft(next)
        setEditingIndex(null)
        setState('ready')
      } else {
        setError(res.error ?? '读取全局记忆失败')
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

  const dirty = serializeMemoryState(draft) !== serializeMemoryState(initialState)
  const valid = draft.entries.every((entry) => entry.content.trim().length > 0)

  const updateEntry = (index: number, patch: Partial<AgentGlobalMemoryEntry>): void => {
    setDraft((current) => ({
      ...current,
      entries: current.entries.map((entry, entryIndex) => (entryIndex === index ? { ...entry, ...patch } : entry))
    }))
  }

  const removeEntry = (index: number): void => {
    setDraft((current) => ({
      ...current,
      entries: current.entries.filter((_, entryIndex) => entryIndex !== index)
    }))
    setEditingIndex(null)
  }

  const finishEditing = (index: number): void => {
    if (!draft.entries[index]?.content.trim()) {
      removeEntry(index)
      return
    }
    setEditingIndex(null)
  }

  const addEntry = (): void => {
    setDraft((current) => ({
      ...current,
      entries: [...current.entries, { key: '', date: '', content: '' }]
    }))
    setEditingIndex(draft.entries.length)
  }

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    setSavedTick(false)
    try {
      const res = await getAgentApi().agentSetGlobalMemory(draft)
      if (res.success) {
        await load()
        setSavedTick(true)
        if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
        savedTimerRef.current = setTimeout(() => setSavedTick(false), 2000)
      } else {
        setError(res.error ?? '保存全局记忆失败')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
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
          {initialState.preamble.trim() && (
            <div className="mb-3">
              <div className="mb-1.5 px-1 text-caption text-text-secondary">开头内容</div>
              <textarea
                value={draft.preamble}
                onChange={(e) => setDraft((current) => ({ ...current, preamble: e.target.value }))}
                spellCheck={false}
                className="min-h-24 w-full resize-y rounded-lg border border-white/70 bg-white/55 px-3 py-2.5 font-mono text-label leading-relaxed text-text-primary focus:border-primary/40 focus:outline-none dark:border-white/10 dark:bg-white/5"
              />
            </div>
          )}
          <div className="space-y-3">
            {draft.entries.map((entry, index) => (
              <div
                key={`memory-entry-${index}`}
                className="rounded-lg border border-black/[0.06] bg-white/45 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.04]"
              >
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-caption text-text-secondary/70">{entry.date || '新增'}</div>
                    {editingIndex === index ? (
                      <textarea
                        value={entry.content}
                        onChange={(e) => updateEntry(index, { content: e.target.value })}
                        spellCheck={false}
                        placeholder="记忆内容"
                        autoFocus
                        className="mt-1.5 min-h-24 w-full resize-y rounded-lg border border-white/70 bg-white/55 px-3 py-2.5 font-mono text-label leading-relaxed text-text-primary placeholder:text-text-secondary/50 focus:border-primary/40 focus:outline-none dark:border-white/10 dark:bg-white/5"
                      />
                    ) : (
                      <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-label leading-relaxed text-text-primary">
                        {entry.content}
                      </p>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => (editingIndex === index ? finishEditing(index) : setEditingIndex(index))}
                    aria-label={editingIndex === index ? '完成编辑记忆' : '编辑记忆'}
                    className="px-2"
                  >
                    <AppIcon name={editingIndex === index ? 'check' : 'edit'} size={14} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeEntry(index)}
                    aria-label="删除记忆"
                    className="px-2"
                  >
                    <AppIcon name="delete" size={14} />
                  </Button>
                </div>
              </div>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2 px-1">
            <Button variant="secondary" size="sm" onClick={addEntry}>
              <AppIcon name="add" size={14} />
              添加
            </Button>
            <span className="min-w-0 flex-1 truncate font-mono text-caption text-text-secondary/70" title={memoryPath}>
              {memoryPath}
            </span>
            {error && <span className="shrink-0 text-caption text-rose-600 dark:text-rose-400">{error}</span>}
            {savedTick && !error && (
              <span className="shrink-0 text-caption text-emerald-600 dark:text-emerald-400">已保存</span>
            )}
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleSave()}
              disabled={!dirty || !valid || saving}
              className="px-3.5"
            >
              {saving ? '保存中…' : '保存'}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
