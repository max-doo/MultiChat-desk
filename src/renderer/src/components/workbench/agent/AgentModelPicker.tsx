import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import { useAgentSessionApi, useAgentSessionStore } from '../../../store/agentSessionStore'
import { AgentModelImageInputIcon } from './AgentModelCapabilities'
import { getAgentModelCapabilitySearchText } from './agentModelCapabilityUtils'
import {
  THINKING_LABELS,
  type AgentFavoriteModel,
  type AgentProvider,
  type AgentProviderModel,
  type AgentThinkingLevel
} from '../../../types/agent'

interface AgentModelPickerProps {
  onClose: () => void
  initialQuery?: string
}

interface PickerItem {
  provider: AgentProvider
  model: AgentProviderModel
}

const ROW_HEIGHT = 48
const SECTION_HEADER_HEIGHT = 28
const DIVIDER_HEIGHT = 13
const VIEWPORT_HEIGHT = 280
const OVERSCAN_PX = 240

type FlatEntry =
  | { kind: 'pinned-header'; key: string; count: number; height: number }
  | { kind: 'divider'; key: string; height: number }
  | {
      kind: 'provider-header'
      key: string
      provider: AgentProvider
      count: number
      isCollapsed: boolean
      quotaBadge: string | null
      height: number
    }
  | {
      kind: 'model'
      key: string
      provider: AgentProvider
      model: AgentProviderModel
      showRemoveRecent: boolean
      height: number
    }

function matchesQuery(provider: AgentProvider, model: AgentProviderModel, q: string): boolean {
  if (!q) return true
  const ctxLabel = model.contextWindow ? `${Math.round(model.contextWindow / 1000)}k` : ''
  return (
    model.name.toLowerCase().includes(q) ||
    model.id.toLowerCase().includes(q) ||
    provider.name.toLowerCase().includes(q) ||
    provider.id.toLowerCase().includes(q) ||
    ctxLabel.toLowerCase().includes(q) ||
    getAgentModelCapabilitySearchText(model).includes(q)
  )
}

function findFirstVisibleIndex(offsets: number[], entries: FlatEntry[], minY: number): number {
  let low = 0
  let high = entries.length - 1
  let result = entries.length
  while (low <= high) {
    const mid = (low + high) >> 1
    if (offsets[mid] + entries[mid].height > minY) {
      result = mid
      high = mid - 1
    } else {
      low = mid + 1
    }
  }
  return result
}

interface ModelRowProps {
  provider: AgentProvider
  model: AgentProviderModel
  isActive: boolean
  isFav: boolean
  showRemoveRecent: boolean
  saving: boolean
  isFavBusy: boolean
  isRemovingRecent: boolean
  onSelect: (provider: AgentProvider, model: AgentProviderModel) => void
  onToggleFavorite: (e: React.MouseEvent, provider: AgentProvider, model: AgentProviderModel) => void
  onRemoveRecent: (e: React.MouseEvent, provider: AgentProvider, model: AgentProviderModel) => void
}

const ModelRow = memo(function ModelRow({
  provider,
  model,
  isActive,
  isFav,
  showRemoveRecent,
  saving,
  isFavBusy,
  isRemovingRecent,
  onSelect,
  onToggleFavorite,
  onRemoveRecent
}: ModelRowProps): JSX.Element {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelect(provider, model)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(provider, model)
        }
      }}
      aria-disabled={saving}
      className={`group/row relative h-12 w-full text-left px-2.5 rounded-lg flex items-center justify-between transition-colors cursor-pointer ${
        isActive
          ? 'bg-primary-fill/10'
          : 'hover:bg-surface-hover'
      } ${saving ? 'opacity-60 pointer-events-none' : ''}`}
    >
      <div className={`min-w-0 flex-1 ${showRemoveRecent ? 'pr-14' : 'pr-7'}`}>
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`min-w-0 flex-1 truncate text-label leading-tight ${
              isActive
                ? 'text-fg-primary font-semibold'
                : 'text-fg-primary font-medium'
            }`}
          >
            {model.name}
          </span>
          <AgentModelImageInputIcon model={model} />
        </div>
        <div className="text-caption text-fg-muted truncate mt-0.5">
          {provider.id}
          {model.contextWindow ? ` · ${Math.round(model.contextWindow / 1000)}k 上下文` : ''}
        </div>
      </div>
      {showRemoveRecent && (
        <button
          type="button"
          onClick={(e) => onRemoveRecent(e, provider, model)}
          disabled={isRemovingRecent}
          title="移出常用模型"
          aria-label="移出常用模型"
          className={`absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-fg-muted transition-all hover:bg-surface-hover hover:text-danger disabled:opacity-40 ${
            isRemovingRecent ? 'opacity-40' : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100'
          }`}
        >
          <AppIcon name="close" size={13} />
        </button>
      )}
      <button
        type="button"
        onClick={(e) => onToggleFavorite(e, provider, model)}
        disabled={isFavBusy}
        title={isFav ? '移出常用模型' : '加入常用模型'}
        aria-label={isFav ? '移出常用模型' : '加入常用模型'}
        className={`absolute top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full transition-all hover:bg-surface-hover disabled:opacity-40 ${
          showRemoveRecent ? 'right-7' : 'right-1.5'
        } ${
          isFav
            ? 'text-accent-amber'
            : 'text-fg-disabled hover:text-accent-amber'
        } ${isFavBusy ? 'opacity-40' : 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100'}`}
      >
        <AppIcon name="star" size={13} fill={isFav ? 'currentColor' : 'none'} />
      </button>
    </div>
  )
})

export function AgentModelPicker({
  onClose,
  initialQuery = ''
}: AgentModelPickerProps): JSX.Element {
  const storeApi = useAgentSessionApi()
  const snapshot = useAgentSessionStore((s) => s.snapshot)
  const isInitialLoading = useAgentSessionStore(
    (s) => s.snapshotLoading && !(s.snapshot?.providers?.length)
  )
  const providerQuotas = useAgentSessionStore((s) => s.providerQuotas)
  const sessionStatus = useAgentSessionStore((s) => s.sessionStatus)
  const setModel = useAgentSessionStore((s) => s.setModel)
  const setThinkingLevel = useAgentSessionStore((s) => s.setThinkingLevel)
  const setModelFavorite = useAgentSessionStore((s) => s.setModelFavorite)
  const removeRecentModels = useAgentSessionStore((s) => s.removeRecentModels)
  const fetchSnapshot = useAgentSessionStore((s) => s.fetchSnapshot)
  const fetchProviderQuotas = useAgentSessionStore((s) => s.fetchProviderQuotas)
  const ensureProviderModelsFresh = useAgentSessionStore((s) => s.ensureProviderModelsFresh)
  const openAgentSettings = useAgentSessionStore((s) => s.openAgentSettings)

  const [query, setQuery] = useState(initialQuery)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [collapsedProviders, setCollapsedProviders] = useState<Record<string, boolean>>({})
  const [favBusy, setFavBusy] = useState<string | null>(null)
  const [removingRecent, setRemovingRecent] = useState<string | null>(null)
  const [scrollTop, setScrollTop] = useState(0)

  const inputRef = useRef<HTMLInputElement>(null)
  const listScrollRef = useRef<HTMLDivElement>(null)
  const favBusyRef = useRef<string | null>(null)
  const removingRecentRef = useRef<string | null>(null)
  const savingRef = useRef(false)

  const toggleProvider = useCallback((providerId: string): void => {
    setCollapsedProviders((prev) => ({ ...prev, [providerId]: !prev[providerId] }))
  }, [])

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
    let cancelled = false
    const refreshCatalogs = async (): Promise<void> => {
      let currentSnapshot = storeApi.getState().snapshot
      if (!currentSnapshot || currentSnapshot.providers.length === 0) {
        await fetchSnapshot()
        currentSnapshot = storeApi.getState().snapshot
      }
      if (cancelled || !currentSnapshot) return
      for (const provider of currentSnapshot.providers) {
        if (provider.configured && !provider.disabled) {
          void ensureProviderModelsFresh(provider.id)
        }
      }
    }
    void refreshCatalogs()
    const timer = window.setTimeout(() => {
      void fetchProviderQuotas(false)
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [storeApi, fetchSnapshot, fetchProviderQuotas, ensureProviderModelsFresh])

  const active = sessionStatus?.active ?? snapshot?.active
  const thinkingLevel: AgentThinkingLevel = active?.thinkingLevel ?? 'off'
  const thinkingLevels = active?.availableThinkingLevels ?? []
  const supportsThinking = Boolean(active?.supportsThinking && thinkingLevels.length > 1)
  const currentThinkingIndex = Math.max(0, thinkingLevels.indexOf(thinkingLevel))

  const groups = useMemo(() => {
    const providers = snapshot?.providers ?? []
    const q = query.trim().toLowerCase()
    const result: Array<{ provider: AgentProvider; items: PickerItem[] }> = []
    for (const provider of providers) {
      if (provider.disabled) continue
      const items = provider.models
        .filter((model) => model.available)
        .filter((model) => matchesQuery(provider, model, q))
        .map((model) => ({ provider, model }))
      if (items.length > 0) result.push({ provider, items })
    }
    return result
  }, [snapshot, query])

  const total = useMemo(() => groups.reduce((sum, group) => sum + group.items.length, 0), [groups])

  const favoriteKeys = useMemo(
    () => new Set((snapshot?.favorites ?? []).map((f) => `${f.providerId}:${f.modelId}`)),
    [snapshot]
  )

  const pinnedItems = useMemo(() => {
    const providers = snapshot?.providers ?? []
    const q = query.trim().toLowerCase()
    const seen = new Set<string>()
    const items: Array<PickerItem & { fromRecent: boolean }> = []
    const push = (fav: AgentFavoriteModel): void => {
      const provider = providers.find((p) => p.id === fav.providerId)
      if (!provider || provider.disabled) return
      const model = provider.models.find((m) => m.id === fav.modelId)
      if (!model || !model.available) return
      if (!matchesQuery(provider, model, q)) return
      const key = `${provider.id}:${model.id}`
      if (seen.has(key)) return
      seen.add(key)
      items.push({ provider, model, fromRecent: !favoriteKeys.has(key) })
    }
    for (const fav of snapshot?.favorites ?? []) push(fav)
    for (const rec of snapshot?.recent ?? []) push(rec)
    return items
  }, [snapshot, query, favoriteKeys])

  const providerList = snapshot?.providers ?? []
  const hasConfiguredProvider = providerList.some((provider) => provider.configured && !provider.disabled)
  const isSearching = query.trim().length > 0
  const showEmptyState = total === 0 && pinnedItems.length === 0

  const { entries, offsets, totalHeight } = useMemo(() => {
    const list: FlatEntry[] = []
    const tops: number[] = []
    let cursor = 0

    const pushEntry = (entry: FlatEntry): void => {
      tops.push(cursor)
      list.push(entry)
      cursor += entry.height
    }

    if (pinnedItems.length > 0) {
      pushEntry({
        kind: 'pinned-header',
        key: 'pinned-header',
        count: pinnedItems.length,
        height: SECTION_HEADER_HEIGHT
      })
      for (const { provider, model, fromRecent } of pinnedItems) {
        pushEntry({
          kind: 'model',
          key: `fav:${provider.id}:${model.id}`,
          provider,
          model,
          showRemoveRecent: fromRecent,
          height: ROW_HEIGHT
        })
      }
      if (groups.length > 0) {
        pushEntry({
          kind: 'divider',
          key: 'pinned-divider',
          height: DIVIDER_HEIGHT
        })
      }
    }

    for (const { provider, items } of groups) {
      const isCollapsed = !isSearching && Boolean(collapsedProviders[provider.id])
      const quota = providerQuotas[provider.id]
      const firstWin = quota?.windows.find((w) => typeof w.remainingPercent === 'number')
      const quotaBadge = quota?.balanceText
        ? quota.balanceText
        : firstWin && typeof firstWin.remainingPercent === 'number'
          ? `余 ${Math.round(firstWin.remainingPercent)}%`
          : null

      pushEntry({
        kind: 'provider-header',
        key: `provider:${provider.id}`,
        provider,
        count: items.length,
        isCollapsed,
        quotaBadge,
        height: SECTION_HEADER_HEIGHT
      })

      if (!isCollapsed) {
        for (const { model } of items) {
          pushEntry({
            kind: 'model',
            key: `${provider.id}:${model.id}`,
            provider,
            model,
            showRemoveRecent: false,
            height: ROW_HEIGHT
          })
        }
      }
    }

    return { entries: list, offsets: tops, totalHeight: cursor }
  }, [pinnedItems, groups, isSearching, collapsedProviders, providerQuotas])

  const effectiveScrollTop = Math.min(scrollTop, Math.max(0, totalHeight - VIEWPORT_HEIGHT))
  const visibleSlice = useMemo(() => {
    if (entries.length === 0) return { start: 0, end: -1 }
    const minY = Math.max(0, effectiveScrollTop - OVERSCAN_PX)
    const maxY = effectiveScrollTop + VIEWPORT_HEIGHT + OVERSCAN_PX
    const start = findFirstVisibleIndex(offsets, entries, minY)
    if (start >= entries.length) return { start: 0, end: -1 }
    let end = start
    while (end + 1 < entries.length && offsets[end + 1] < maxY) {
      end += 1
    }
    return { start, end }
  }, [entries, offsets, effectiveScrollTop])

  const updateQuery = useCallback((nextQuery: string): void => {
    setQuery(nextQuery)
    setScrollTop(0)
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0
    }
  }, [])

  const handleToggleFavorite = useCallback(
    (e: React.MouseEvent, provider: AgentProvider, model: AgentProviderModel): void => {
      e.stopPropagation()
      const key = `${provider.id}:${model.id}`
      if (favBusyRef.current === key) return
      favBusyRef.current = key
      setFavBusy(key)
      const currentlyFav = Boolean(
        storeApi
          .getState()
          .snapshot?.favorites.some((f) => f.providerId === provider.id && f.modelId === model.id)
      )
      void setModelFavorite(provider.id, model.id, !currentlyFav).finally(() => {
        if (favBusyRef.current === key) {
          favBusyRef.current = null
        }
        setFavBusy((cur) => (cur === key ? null : cur))
      })
    },
    [storeApi, setModelFavorite]
  )

  const handleRemoveRecent = useCallback(
    (e: React.MouseEvent, provider: AgentProvider, model: AgentProviderModel): void => {
      e.stopPropagation()
      const key = `${provider.id}:${model.id}`
      if (removingRecentRef.current === key) return
      removingRecentRef.current = key
      setRemovingRecent(key)
      void removeRecentModels([{ providerId: provider.id, modelId: model.id }]).finally(() => {
        if (removingRecentRef.current === key) {
          removingRecentRef.current = null
        }
        setRemovingRecent((cur) => (cur === key ? null : cur))
      })
    },
    [removeRecentModels]
  )

  const handleSelect = useCallback(
    (provider: AgentProvider, model: AgentProviderModel): void => {
      if (savingRef.current) return
      if (active?.providerId === provider.id && active.modelId === model.id) {
        onClose()
        return
      }
      savingRef.current = true
      setSaving(true)
      setError('')
      void setModel(model.id, provider.id)
        .then((result) => {
          savingRef.current = false
          setSaving(false)
          if (result.ok) onClose()
          else setError(result.error || '切换模型失败')
        })
        .catch((err: unknown) => {
          savingRef.current = false
          setSaving(false)
          setError(err instanceof Error ? err.message : '切换模型失败')
        })
    },
    [active?.providerId, active?.modelId, onClose, setModel]
  )

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const index = Number(e.target.value)
    const nextLevel = thinkingLevels[index]
    if (nextLevel && nextLevel !== thinkingLevel) {
      void setThinkingLevel(nextLevel)
    }
  }

  const thinkingRatio =
    thinkingLevels.length > 1 ? currentThinkingIndex / (thinkingLevels.length - 1) : 0

  return (
    <div className="flex flex-col text-label w-full select-none">
      <div className="px-3.5 py-2.5 border-b border-border-subtle">
        <div className="flex items-center gap-2">
          <AppIcon
            name="search"
            size={15}
            className="text-fg-muted shrink-0"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => updateQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                if (query) updateQuery('')
                else onClose()
              }
            }}
            placeholder="搜索模型、厂商、上下文或能力..."
            className="w-full bg-transparent text-body text-fg-primary placeholder:text-fg-muted/60 focus:outline-none"
          />
        </div>
      </div>

      <div
        ref={listScrollRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        className="max-h-[280px] overflow-y-auto px-2 py-2"
      >
        {showEmptyState ? (
          (() => {
            if (isInitialLoading) {
              return (
                <div className="flex items-center justify-center gap-2 px-3 py-6 text-label text-fg-muted">
                  <AppIcon name="sync" size={14} className="animate-spin shrink-0" />
                  <span>正在读取模型目录…</span>
                </div>
              )
            }
            if (isSearching) {
              return (
                <div className="px-3 py-6 text-center space-y-2">
                  <div className="text-fg-muted text-label">没有匹配的模型</div>
                  <button
                    type="button"
                    onClick={() => updateQuery('')}
                    className="text-primary hover:opacity-80 transition-opacity font-medium text-label"
                  >
                    清除搜索
                  </button>
                </div>
              )
            }
            if (!hasConfiguredProvider) {
              return (
                <div className="px-3 py-6 flex flex-col items-center text-center">
                  <div className="w-9 h-9 rounded-full bg-primary-fill/10 text-primary flex items-center justify-center mb-2.5">
                    <AppIcon name="key" size={16} />
                  </div>
                  <div className="text-body font-medium text-fg-primary">尚未连接模型供应商</div>
                  <div className="mt-1 text-caption text-fg-muted leading-relaxed">
                    连接一个供应商后，它的模型会显示在这里供选择
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose()
                      openAgentSettings()
                    }}
                    className="mt-3 h-8 rounded-lg bg-primary-fill px-4 text-label font-medium text-on-fill transition-opacity hover:opacity-90"
                  >
                    去连接供应商
                  </button>
                </div>
              )
            }
            return (
              <div className="px-3 py-6 flex flex-col items-center text-center">
                <div className="w-9 h-9 rounded-full bg-surface-hover text-fg-muted flex items-center justify-center mb-2.5">
                  <AppIcon name="smart_toy" size={16} />
                </div>
                <div className="text-body font-medium text-fg-primary">暂无可用模型</div>
                <div className="mt-1 text-caption text-fg-muted leading-relaxed">
                  在供应商设置中检查登录状态，或刷新模型目录
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    openAgentSettings()
                  }}
                  className="mt-3 h-8 rounded-lg bg-primary-fill px-4 text-label font-medium text-on-fill transition-opacity hover:opacity-90"
                >
                  打开供应商设置
                </button>
              </div>
            )
          })()
        ) : (
          <div className="relative w-full" style={{ height: totalHeight }}>
            {visibleSlice.end >= visibleSlice.start &&
              entries.slice(visibleSlice.start, visibleSlice.end + 1).map((entry, offsetIdx) => {
                const idx = visibleSlice.start + offsetIdx
                const top = offsets[idx]
                if (entry.kind === 'pinned-header') {
                  return (
                    <div
                      key={entry.key}
                      style={{ position: 'absolute', top, left: 0, right: 0, height: entry.height }}
                      className="px-2 flex items-center gap-1.5 text-label text-fg-muted font-medium"
                    >
                      <AppIcon name="star" size={12} className="text-accent-amber shrink-0" fill="currentColor" />
                      <span className="truncate">常用模型</span>
                      <span className="shrink-0 ml-auto text-caption tabular-nums">{entry.count}</span>
                    </div>
                  )
                }
                if (entry.kind === 'divider') {
                  return (
                    <div
                      key={entry.key}
                      style={{ position: 'absolute', top, left: 0, right: 0, height: entry.height }}
                      className="flex items-center px-1"
                    >
                      <div className="w-full border-t border-border-subtle" />
                    </div>
                  )
                }
                if (entry.kind === 'provider-header') {
                  return (
                    <div
                      key={entry.key}
                      style={{ position: 'absolute', top, left: 0, right: 0, height: entry.height }}
                    >
                      <button
                        type="button"
                        onClick={() => toggleProvider(entry.provider.id)}
                        aria-expanded={!entry.isCollapsed}
                        className="w-full h-full px-2 rounded-lg flex items-center justify-between text-label text-fg-muted font-medium hover:text-fg-primary hover:bg-surface-subtle transition-colors"
                      >
                        <span className="flex items-center gap-1 min-w-0">
                          <AppIcon
                            name="expand_more"
                            size={12}
                            className={`shrink-0 transition-transform duration-150 ${
                              entry.isCollapsed ? '-rotate-90' : ''
                            }`}
                          />
                          <span className="truncate">{entry.provider.name}</span>
                        </span>
                        <span className="shrink-0 flex items-center gap-1.5 ml-2">
                          {entry.quotaBadge && (
                            <span className="rounded bg-success/10 px-1.5 py-0.5 font-mono text-tiny text-success">
                              {entry.quotaBadge}
                            </span>
                          )}
                          <span className="text-caption tabular-nums">{entry.count}</span>
                        </span>
                      </button>
                    </div>
                  )
                }
                const modelKey = `${entry.provider.id}:${entry.model.id}`
                const isActive =
                  active?.providerId === entry.provider.id && active.modelId === entry.model.id
                return (
                  <div
                    key={entry.key}
                    style={{ position: 'absolute', top, left: 0, right: 0, height: entry.height }}
                  >
                    <ModelRow
                      provider={entry.provider}
                      model={entry.model}
                      isActive={isActive}
                      isFav={favoriteKeys.has(modelKey)}
                      showRemoveRecent={entry.showRemoveRecent}
                      saving={saving}
                      isFavBusy={favBusy === modelKey}
                      isRemovingRecent={removingRecent === modelKey}
                      onSelect={handleSelect}
                      onToggleFavorite={handleToggleFavorite}
                      onRemoveRecent={handleRemoveRecent}
                    />
                  </div>
                )
              })}
          </div>
        )}
      </div>

      {error && (
        <div className="px-3.5 py-2 border-t border-border-subtle text-label text-danger">
          {error}
        </div>
      )}

      <div className="border-t border-border-subtle px-3.5 py-3">
        {supportsThinking ? (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-label font-semibold text-fg-primary">
                思考强度
              </span>
              <span className="px-2.5 py-0.5 rounded-full bg-primary-fill/10 text-primary border border-primary/30 text-caption font-semibold">
                {THINKING_LABELS[thinkingLevel] ?? thinkingLevel}
              </span>
            </div>

            <div>
              <div
                className="relative h-6 rounded-full overflow-hidden select-none"
                style={{ background: 'var(--thinking-slider-track)' }}
              >
                {/* 强度色阶是固定的控件语义，明暗外观保持同一套渐变。 */}
                <div
                  className="absolute inset-0 transition-all duration-150"
                  style={{
                    clipPath: `inset(0 calc((100% - 24px) * ${1 - thinkingRatio}) 0 0 round 9999px)`,
                    background: 'var(--thinking-slider-fill)'
                  }}
                />
                {thinkingLevels.map((lvl, idx) => {
                  const ratio =
                    thinkingLevels.length > 1 ? idx / (thinkingLevels.length - 1) : 0
                  const isPassed = idx <= currentThinkingIndex
                  return (
                    <span
                      key={lvl}
                      className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-1.5 h-1.5 rounded-full pointer-events-none transition-colors"
                      style={{
                        left: `calc(12px + (100% - 24px) * ${ratio})`,
                        background: isPassed
                          ? 'var(--thinking-slider-dot-passed)'
                          : 'var(--thinking-slider-dot-idle)'
                      }}
                    />
                  )
                })}
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-5 h-5 rounded-full pointer-events-none transition-all duration-150"
                  style={{
                    left: `calc(12px + (100% - 24px) * ${thinkingRatio})`,
                    background: 'var(--thinking-slider-thumb-bg)',
                    border: '1px solid var(--thinking-slider-thumb-border)',
                    boxShadow: 'var(--thinking-slider-thumb-shadow)'
                  }}
                />
                <input
                  type="range"
                  min={0}
                  max={thinkingLevels.length - 1}
                  step={1}
                  value={currentThinkingIndex}
                  onChange={handleSliderChange}
                  aria-label="思考强度"
                  className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
              </div>
              <div className="flex justify-between items-center mt-1.5 px-1">
                {thinkingLevels.map((lvl, idx) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => void setThinkingLevel(lvl)}
                    className={`text-caption transition-colors cursor-pointer ${
                      idx === currentThinkingIndex
                        ? 'text-primary font-semibold'
                        : 'text-fg-muted hover:text-fg-primary'
                    }`}
                  >
                    {THINKING_LABELS[lvl] ?? lvl}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center text-fg-muted text-label py-0.5">
            <span className="text-caption">当前模型不支持思考强度调节</span>
          </div>
        )}
      </div>
    </div>
  )
}
