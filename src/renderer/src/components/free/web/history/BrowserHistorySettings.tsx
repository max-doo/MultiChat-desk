import { useEffect, useState } from 'react'
import {
  BROWSER_HISTORY_RETENTION_OPTIONS,
  type BrowserHistoryRetentionDays,
  type BrowserHistorySettings
} from '../../../../../../shared/types/browserHistory'
import ConfirmModal from '../../../ConfirmModal'
import { AppIcon } from '../../../icons/AppIcon'

interface Feedback {
  tone: 'success' | 'error'
  message: string
}

export function BrowserHistorySettings(): JSX.Element {
  const [settings, setSettings] = useState<BrowserHistorySettings | null>(null)
  const [saving, setSaving] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)

  useEffect(() => {
    let disposed = false
    void window.api.browserHistory
      .getSettings()
      .then((result) => {
        if (disposed) return
        if (!result.success || !result.data) {
          throw new Error(result.error || '浏览历史设置读取失败')
        }
        setSettings(result.data)
      })
      .catch((error: unknown) => {
        if (disposed) return
        setFeedback({
          tone: 'error',
          message: error instanceof Error ? error.message : String(error)
        })
      })
    return () => {
      disposed = true
    }
  }, [])

  const updateRetention = async (value: BrowserHistoryRetentionDays): Promise<void> => {
    if (saving || !settings) return
    const previous = settings
    setSaving(true)
    setFeedback(null)
    setSettings({ retentionDays: value })
    try {
      const result = await window.api.browserHistory.updateSettings(value)
      if (!result.success || !result.data) {
        throw new Error(result.error || '保留时长更新失败')
      }
      setSettings(result.data)
    } catch (error: unknown) {
      setSettings(previous)
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setSaving(false)
    }
  }

  const clearHistory = async (): Promise<void> => {
    if (clearing) return
    setClearOpen(false)
    setClearing(true)
    setFeedback(null)
    try {
      const result = await window.api.browserHistory.clear()
      if (!result.success) throw new Error(result.error || '清空浏览历史失败')
      setFeedback({ tone: 'success', message: '已清空浏览历史' })
    } catch (error: unknown) {
      setFeedback({
        tone: 'error',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setClearing(false)
    }
  }

  return (
    <>
      <div className="space-y-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="text-body font-medium text-text-primary">保留时长</div>
            <div className="mt-0.5 text-caption text-text-secondary">最多 10,000 条</div>
          </div>
          <select
            value={settings?.retentionDays ?? 90}
            disabled={!settings || saving}
            onChange={(event) =>
              void updateRetention(Number(event.target.value) as BrowserHistoryRetentionDays)
            }
            className="h-9 w-32 rounded-lg border border-slate-200 bg-white px-2.5 text-body text-text-primary outline-none transition-colors focus:border-primary disabled:opacity-50 dark:border-white/10 dark:bg-gray-800"
          >
            {BROWSER_HISTORY_RETENTION_OPTIONS.map((days) => (
              <option key={days} value={days}>
                {days} 天
              </option>
            ))}
          </select>
        </div>

        <div className="border-t border-black/5 dark:border-white/5" />

        <div className="flex justify-end">
          <button
            type="button"
            disabled={clearing}
            onClick={() => setClearOpen(true)}
            className="flex h-9 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3.5 text-body font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50 dark:border-white/10 dark:bg-white/5"
          >
            <AppIcon name={clearing ? 'progress_activity' : 'delete_sweep'} size={14} className={clearing ? 'animate-spin' : ''} />
            <span>{clearing ? '清空中…' : '清空浏览历史'}</span>
          </button>
        </div>

        {feedback && (
          <div
            className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-label ${
              feedback.tone === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
                : 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
            }`}
          >
            <span>{feedback.message}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="shrink-0 opacity-70 hover:opacity-100"
              title="关闭"
            >
              <AppIcon name="close" size={14} />
            </button>
          </div>
        )}
      </div>

      <ConfirmModal
        isOpen={clearOpen}
        title="清空浏览历史"
        message="清空全部浏览历史？"
        confirmText="清空"
        onConfirm={clearHistory}
        onCancel={() => setClearOpen(false)}
      />
    </>
  )
}
