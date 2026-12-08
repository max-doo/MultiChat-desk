import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentGlobalMemoryEntry } from '../../../../../shared/types/agentRuntime'
import type { AgentIpcApi } from '../../../types/agent'
import { AppIcon } from '../../icons/AppIcon'
import Modal from '../../ui/Modal'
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

// 持久化模型：无草稿、无保存按钮。输入防抖自动落盘，删除确认后立即落盘。
// 写入串行化（chainRef 排队的 promise 链），避免快速连续操作产生并发乱序写。
export function AgentGlobalMemorySettings(): JSX.Element {
  const [state, setState] = useState<LoadState>('loading')
  const [memoryPath, setMemoryPath] = useState('')
  const [draft, setDraft] = useState<MemoryState>({ preamble: '', entries: [] })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [savedTick, setSavedTick] = useState(false)
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chainRef = useRef<Promise<void>>(Promise.resolve())
  const persistedRef = useRef('')
  const [pendingDeleteIndex, setPendingDeleteIndex] = useState<number | null>(null)

  // 空内容条目是未填写的瞬态行，写入主进程会因校验失败而报错，落盘前剥离；
  // 剥离后自动消失的瞬态行与原 finishEditing 语义一致。
  function buildPayload(source: MemoryState): MemoryState {
    return {
      preamble: source.preamble,
      entries: source.entries.filter((entry) => entry.content.trim().length > 0)
    }
  }

  const persistNow = useCallback((source: MemoryState): void => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }
    const payload = buildPayload(source)
    const serialized = serializeMemoryState(payload)
    chainRef.current = chainRef.current.then(async () => {
      if (serialized === persistedRef.current) return
      setSaving(true)
      setError(null)
      try {
        const res = await getAgentApi().agentSetGlobalMemory(payload)
        if (res.success) {
          persistedRef.current = serialized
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
    })
  }, [])

  const schedulePersist = useCallback((source: MemoryState): void => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null
      persistNow(source)
    }, 600)
  }, [persistNow])

  const updateDraft = useCallback((updater: (current: MemoryState) => MemoryState): void => {
    setDraft((current) => {
      const next = updater(current)
      schedulePersist(next)
      return next
    })
  }, [schedulePersist])

  const load = useCallback(async (): Promise<void> => {
    setState('loading')
    setError(null)
    try {
      const res = await getAgentApi().agentGetGlobalMemory()
      if (res.success && res.data) {
        const next = { preamble: res.data.preamble, entries: res.data.entries }
        setMemoryPath(res.data.path)
        setDraft(next)
        persistedRef.current = serializeMemoryState(buildPayload(next))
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
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [load])

  const updateEntry = (index: number, patch: Partial<AgentGlobalMemoryEntry>): void => {
    updateDraft((current) => ({
      ...current,
      entries: current.entries.map((entry, entryIndex) => (entryIndex === index ? { ...entry, ...patch } : entry))
    }))
  }

  const removeEntry = (index: number): void => {
    setPendingDeleteIndex(null)
    setDraft((current) => {
      const next = {
        ...current,
        entries: current.entries.filter((_, entryIndex) => entryIndex !== index)
      }
      persistNow(next)
      return next
    })
  }

  const requestRemoveEntry = (index: number): void => {
    // 空条目本就是未落盘的瞬态行，直接删不打扰；有内容的条目先弹确认再立即落盘。
    if (!draft.entries[index]?.content.trim()) {
      removeEntry(index)
      return
    }
    setPendingDeleteIndex(index)
  }

  const pendingDeleteEntry = pendingDeleteIndex !== null ? draft.entries[pendingDeleteIndex] : null

  const addEntry = (): void => {
    setDraft((current) => ({
      ...current,
      entries: [...current.entries, { key: '', date: '', content: '' }]
    }))
  }

  const entryEditorClass =
    'mt-1.5 min-h-24 w-full resize-y rounded-lg border border-white/70 bg-white/55 px-3 py-2.5 font-mono text-label leading-relaxed text-text-primary placeholder:text-text-secondary/50 focus:border-primary/40 focus:outline-none dark:border-white/10 dark:bg-white/5'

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
          {draft.preamble.trim() && (
            <div className="mb-3">
              <div className="mb-1.5 px-1 text-caption text-text-secondary">开头内容</div>
              <textarea
                value={draft.preamble}
                onChange={(e) => updateDraft((current) => ({ ...current, preamble: e.target.value }))}
                spellCheck={false}
                className="min-h-24 w-full resize-y rounded-lg border border-white/70 bg-white/55 px-3 py-2.5 font-mono text-label leading-relaxed text-text-primary focus:border-primary/40 focus:outline-none dark:border-white/10 dark:bg-white/5"
              />
            </div>
          )}
          <div className="space-y-3">
            {draft.entries.map((entry, index) => (
              <div
                key={entry.key || `pending-${index}`}
                className="rounded-lg border border-black/[0.06] bg-white/45 px-3 py-2.5 dark:border-white/10 dark:bg-white/[0.04]"
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-caption text-text-secondary/70">{entry.date || '新增'}</div>
                    <textarea
                      value={entry.content}
                      onChange={(e) => updateEntry(index, { content: e.target.value })}
                      spellCheck={false}
                      placeholder="记忆内容"
                      autoFocus={entry.key === '' && entry.content === ''}
                      className={entryEditorClass}
                    />
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => requestRemoveEntry(index)}
                    aria-label="删除记忆"
                    className="mt-1 px-2"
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
            {!error && saving && (
              <span className="shrink-0 text-caption text-text-secondary">保存中…</span>
            )}
            {!error && !saving && savedTick && (
              <span className="shrink-0 text-caption text-emerald-600 dark:text-emerald-400">已保存</span>
            )}
          </div>
        </>
      )}
      <Modal
        open={pendingDeleteEntry !== null}
        onClose={() => setPendingDeleteIndex(null)}
        size="sm"
        variant="glass"
        className="w-[360px] p-5 text-body"
      >
        {pendingDeleteEntry && pendingDeleteIndex !== null && (
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between font-semibold text-title text-text-primary">
              <span>确认删除</span>
              <button
                type="button"
                onClick={() => setPendingDeleteIndex(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
              >
                <AppIcon name="close" size={19} />
              </button>
            </div>
            <div className="space-y-2 leading-relaxed text-body text-text-secondary">
              <p>确定要删除这条记忆吗？</p>
              <p className="line-clamp-4 whitespace-pre-wrap break-words rounded-lg bg-black/[0.04] px-3 py-2 font-mono text-label text-text-primary dark:bg-white/[0.06]">
                {pendingDeleteEntry.content}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setPendingDeleteIndex(null)}>
                取消
              </Button>
              <Button variant="danger" onClick={() => removeEntry(pendingDeleteIndex)}>
                确认删除
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
