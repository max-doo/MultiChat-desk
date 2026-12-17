import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BrowserHistoryListItem } from '../../../../../../shared/types/browserHistory'
import ConfirmModal from '../../../ConfirmModal'
import { AppIcon } from '../../../icons/AppIcon'
import { SearchInput } from '../../../ui/FormControls'
import { bookmarkHost } from '../bookmarks/bookmarkUtils'
import { FaviconImage } from '../bookmarks/FaviconImage'

export interface BrowserHistoryPanelProps {
  onNavigate: (url: string, disposition: 'current' | 'new-tab') => void
}

interface HistoryGroup {
  key: string
  label: string
  items: BrowserHistoryListItem[]
}

function dayKey(timestamp: number): string {
  const date = new Date(timestamp)
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`
}

function dayLabel(timestamp: number): string {
  const target = new Date(timestamp)
  const now = new Date()
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (dayKey(timestamp) === dayKey(now.getTime())) return '今天'
  if (dayKey(timestamp) === dayKey(yesterday.getTime())) return '昨天'
  return new Intl.DateTimeFormat('zh-CN', {
    year: target.getFullYear() === now.getFullYear() ? undefined : 'numeric',
    month: 'long',
    day: 'numeric'
  }).format(timestamp)
}

function timeLabel(timestamp: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit'
  }).format(timestamp)
}

function groupHistory(items: BrowserHistoryListItem[]): HistoryGroup[] {
  const groups: HistoryGroup[] = []
  for (const item of items) {
    const key = dayKey(item.lastVisitedAt)
    const last = groups[groups.length - 1]
    if (last?.key === key) {
      last.items.push(item)
    } else {
      groups.push({ key, label: dayLabel(item.lastVisitedAt), items: [item] })
    }
  }
  return groups
}

function HistoryRow({
  item,
  favicon,
  removing,
  onOpen,
  onRemove
}: {
  item: BrowserHistoryListItem
  favicon?: string
  removing: boolean
  onOpen: (disposition: 'current' | 'new-tab') => void
  onRemove: () => void
}): JSX.Element {
  return (
    <div className="group flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]">
      <FaviconImage
        url={item.url}
        favicon={favicon}
        title={item.title}
        networkFallback={false}
        className="h-4 w-4 rounded-sm bg-primary-fill/10 text-primary"
      />
      <button
        type="button"
        onClick={(event) => onOpen(event.metaKey || event.ctrlKey ? 'new-tab' : 'current')}
        className="min-w-0 flex-1 text-left"
      >
        <div className="truncate text-body text-text-primary">{item.title}</div>
        <div className="truncate text-caption text-text-secondary">
          {bookmarkHost(item.url)}
        </div>
      </button>
      <span className="shrink-0 text-caption tabular-nums text-text-secondary">
        {timeLabel(item.lastVisitedAt)}
      </span>
      <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <button
          type="button"
          onClick={() => onOpen('new-tab')}
          title="在新标签页打开"
          className="flex h-6 w-6 items-center justify-center rounded-md text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
        >
          <AppIcon name="open_in_new" size={14} />
        </button>
        <button
          type="button"
          onClick={onRemove}
          disabled={removing}
          title="删除记录"
          className="flex h-6 w-6 items-center justify-center rounded-md text-text-secondary hover:bg-rose-500/10 hover:text-rose-500 disabled:opacity-50"
        >
          <AppIcon
            name={removing ? 'progress_activity' : 'delete'}
            size={14}
            className={removing ? 'animate-spin' : ''}
          />
        </button>
      </div>
    </div>
  )
}

export function BrowserHistoryPanel({
  onNavigate
}: BrowserHistoryPanelProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [items, setItems] = useState<BrowserHistoryListItem[]>([])
  const [favicons, setFavicons] = useState<Record<string, string>>({})
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [hasHistory, setHasHistory] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [clearOpen, setClearOpen] = useState(false)
  const requestIdRef = useRef(0)

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 180)
    return () => window.clearTimeout(timer)
  }, [query])

  const loadPage = useCallback(
    async (offset: number, append: boolean): Promise<void> => {
      const requestId = ++requestIdRef.current
      if (append) setLoadingMore(true)
      else setLoading(true)
      setError(null)
      try {
        const result = await window.api.browserHistory.list({
          query: debouncedQuery,
          offset,
          limit: 100
        })
        if (!result.success || !result.data || requestId !== requestIdRef.current) {
          if (!result.success) throw new Error(result.error || '浏览历史读取失败')
          return
        }
        setItems((current) =>
          append ? [...current, ...result.data!.items] : result.data!.items
        )
        setFavicons((current) =>
          append ? { ...current, ...result.data!.favicons } : result.data!.favicons
        )
        setTotal(result.data.total)
        setHasMore(result.data.hasMore)
        if (!debouncedQuery) setHasHistory(result.data.total > 0)
      } catch (loadError: unknown) {
        if (requestId === requestIdRef.current) {
          setError(loadError instanceof Error ? loadError.message : String(loadError))
        }
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false)
          setLoadingMore(false)
        }
      }
    },
    [debouncedQuery]
  )

  useEffect(() => {
    setItems([])
    setFavicons({})
    setTotal(0)
    setHasMore(false)
    void loadPage(0, false)
  }, [loadPage])

  const groups = useMemo(() => groupHistory(items), [items])

  const removeItem = async (item: BrowserHistoryListItem): Promise<void> => {
    if (removingId) return
    setRemovingId(item.id)
    setError(null)
    try {
      const result = await window.api.browserHistory.remove(item.id)
      if (!result.success) throw new Error(result.error || '删除失败')
      if (result.data) {
        const nextTotal = Math.max(0, total - 1)
        setItems((current) => current.filter((candidate) => candidate.id !== item.id))
        setTotal(nextTotal)
        if (!debouncedQuery) setHasHistory(nextTotal > 0)
      }
    } catch (removeError: unknown) {
      setError(removeError instanceof Error ? removeError.message : String(removeError))
    } finally {
      setRemovingId(null)
    }
  }

  const clearHistory = async (): Promise<void> => {
    setClearOpen(false)
    setError(null)
    try {
      const result = await window.api.browserHistory.clear()
      if (!result.success) throw new Error(result.error || '清空浏览历史失败')
      setItems([])
      setFavicons({})
      setTotal(0)
      setHasMore(false)
      setHasHistory(false)
    } catch (clearError: unknown) {
      setError(clearError instanceof Error ? clearError.message : String(clearError))
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 pb-2 pt-2.5">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="搜索历史"
          className="min-w-0 flex-1"
        />
        <button
          type="button"
          onClick={() => setClearOpen(true)}
          disabled={!hasHistory || loading}
          title="清空浏览历史"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-rose-500/10 hover:text-rose-500 disabled:opacity-40"
        >
          <AppIcon name="delete_sweep" size={15} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {loading && (
          <div className="flex items-center justify-center gap-2 py-8 text-body text-text-secondary">
            <AppIcon name="progress_activity" size={16} className="animate-spin" />
            正在读取历史
          </div>
        )}

        {!loading && items.length === 0 && !error && (
          <div className="px-2 py-7 text-center text-body text-text-secondary">
            {debouncedQuery ? '没有匹配的浏览记录' : '暂无浏览记录'}
          </div>
        )}

        {groups.map((group) => (
          <section key={group.key}>
            <div className="px-2 pb-1 pt-2 text-caption font-medium text-text-secondary">
              {group.label}
            </div>
            {group.items.map((item) => (
              <HistoryRow
                key={item.id}
                item={item}
                favicon={item.faviconId ? favicons[item.faviconId] : undefined}
                removing={removingId === item.id}
                onOpen={(disposition) => onNavigate(item.url, disposition)}
                onRemove={() => void removeItem(item)}
              />
            ))}
          </section>
        ))}

        {hasMore && !loading && (
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void loadPage(items.length, true)}
            className="mt-1 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg text-caption text-text-secondary transition-colors hover:bg-black/[0.04] hover:text-text-primary disabled:opacity-50 dark:hover:bg-white/[0.06]"
          >
            {loadingMore && <AppIcon name="progress_activity" size={13} className="animate-spin" />}
            加载更多
          </button>
        )}

        {error && (
          <div className="mx-1 mt-2 flex items-start gap-2 rounded-lg bg-rose-500/10 px-2.5 py-2 text-caption text-rose-600 dark:text-rose-300">
            <span className="min-w-0 flex-1">{error}</span>
            <button type="button" onClick={() => setError(null)} title="关闭">
              <AppIcon name="close" size={12} />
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
    </div>
  )
}
