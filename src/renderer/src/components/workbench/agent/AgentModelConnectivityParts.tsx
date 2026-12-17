import { useEffect, useRef, useState } from 'react'
import type {
  AgentModelConnectivityResult,
  AgentModelConnectivityRunInfo
} from '../../../types/agent'
import { AppIcon } from '../../icons/AppIcon'

export type ConnectivityFilterMode = 'all' | 'ok' | 'error'

export function formatLatency(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return ''
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

export function formatTestedTime(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return ''
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false })
}

export function buildConnectivityTooltip(
  result: AgentModelConnectivityResult,
  requestedModelId: string
): string {
  if (result.status === 'queued') return '排队等待测试'
  if (result.status === 'testing') return '正在测试连通性…'
  if (result.status === 'ok') {
    const latency = formatLatency(result.latencyMs) || '通过'
    const ttft = result.ttftMs !== undefined ? `（首字 ${formatLatency(result.ttftMs)}）` : ''
    const parts = [`可用 · 耗时 ${latency}${ttft}`]
    if (result.responseModel && result.responseModel !== requestedModelId) {
      parts.push(`实际响应模型: ${result.responseModel}`)
    }
    const timeText = formatTestedTime(result.testedAt)
    if (timeText) parts.push(`测试时间: ${timeText}`)
    return parts.join('\n')
  }
  if (result.status === 'error') {
    const parts = [result.errorSummary || '不可用']
    if (result.errorDetail) parts.push(result.errorDetail)
    const timeText = formatTestedTime(result.testedAt)
    if (timeText) parts.push(`测试时间: ${timeText}`)
    return parts.join('\n')
  }
  return '已取消'
}

interface ModelConnectivityStatusBadgeProps {
  result?: AgentModelConnectivityResult
  modelId: string
  expandedError?: boolean
  onToggleError?: () => void
}

export function ModelConnectivityStatusBadge({
  result,
  modelId,
  expandedError = false,
  onToggleError
}: ModelConnectivityStatusBadgeProps): JSX.Element | null {
  if (!result || result.status === 'cancelled') return null

  const tooltip = buildConnectivityTooltip(result, modelId)

  if (result.status === 'queued') {
    return (
      <span
        title={tooltip}
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-black/[0.05] px-2 py-0.5 text-tiny font-medium text-text-secondary dark:bg-white/10"
      >
        <AppIcon name="schedule" size={12} />
        <span>等待中</span>
      </span>
    )
  }

  if (result.status === 'testing') {
    return (
      <span
        title={tooltip}
        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary-fill/10 px-2 py-0.5 text-tiny font-medium text-primary"
      >
        <AppIcon name="progress_activity" size={12} className="animate-spin" />
        <span>测试中</span>
      </span>
    )
  }

  if (result.status === 'ok') {
    const slow = result.latencyMs !== undefined && result.latencyMs >= 2500
    const latencyLabel = formatLatency(result.latencyMs) || '可用'
    const aliased = Boolean(result.responseModel && result.responseModel !== modelId)
    return (
      <span
        title={tooltip}
        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-mono text-tiny font-medium ${
          slow
            ? 'bg-amber-500/10 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
            : 'bg-emerald-500/10 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
        }`}
      >
        <AppIcon name="check_circle" size={12} />
        <span>{latencyLabel}</span>
        {aliased && (
          <span className="max-w-[96px] truncate font-sans opacity-80">
            → {result.responseModel}
          </span>
        )}
      </span>
    )
  }

  return (
    <button
      type="button"
      onClick={onToggleError}
      title={tooltip}
      className="inline-flex max-w-[180px] shrink-0 items-center gap-1 rounded-full bg-rose-500/10 px-2 py-0.5 text-tiny font-medium text-rose-700 transition-colors hover:bg-rose-500/20 dark:bg-rose-500/20 dark:text-rose-300 dark:hover:bg-rose-500/30"
    >
      <AppIcon name="error" size={12} className="shrink-0" />
      <span className="truncate">{result.errorSummary || '不可用'}</span>
      {result.errorDetail && (
        <AppIcon
          name="expand_more"
          size={12}
          className={`shrink-0 transition-transform ${expandedError ? 'rotate-180' : ''}`}
        />
      )}
    </button>
  )
}

export function ModelConnectivityErrorDetail({
  detail,
  testedAt
}: {
  detail: string
  testedAt: number
}): JSX.Element {
  const [copied, setCopied] = useState(false)

  const handleCopy = async (): Promise<void> => {
    try {
      const res = await window.api?.writeClipboardText?.(detail)
      if (res?.success) {
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }
    } catch {
      // ignore clipboard failures
    }
  }

  return (
    <div className="mb-1.5 ml-8 mt-1 flex items-start justify-between gap-2 rounded-lg border border-rose-200/80 bg-rose-50/75 px-2.5 py-1.5 text-caption text-rose-700 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300">
      <div className="min-w-0 flex-1 break-words font-mono">
        {detail}
        {testedAt > 0 && (
          <span className="ml-2 font-sans opacity-70">({formatTestedTime(testedAt)})</span>
        )}
      </div>
      <button
        type="button"
        onClick={() => void handleCopy()}
        className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-caption font-medium text-rose-700 transition-colors hover:bg-rose-500/15 dark:text-rose-200"
        title="复制错误详情"
      >
        <AppIcon name={copied ? 'check' : 'content_copy'} size={12} />
        <span>{copied ? '已复制' : '复制'}</span>
      </button>
    </div>
  )
}

interface ConnectivitySummaryBarProps {
  activeRun: AgentModelConnectivityRunInfo | null
  totalTested: number
  okCount: number
  errorCount: number
  filter: ConnectivityFilterMode
  onFilterChange: (mode: ConnectivityFilterMode) => void
  onRetryFailed: () => void
  onClear: () => void
}

export function ConnectivitySummaryBar({
  activeRun,
  totalTested,
  okCount,
  errorCount,
  filter,
  onFilterChange,
  onRetryFailed,
  onClear
}: ConnectivitySummaryBarProps): JSX.Element | null {
  const isRunning = Boolean(activeRun?.running)
  if (!isRunning && totalTested === 0) return null

  const progressPct =
    activeRun && activeRun.total > 0
      ? Math.min(100, Math.round((activeRun.completed / activeRun.total) * 100))
      : 0

  return (
    <div className="space-y-2 rounded-lg border border-white/70 bg-white/55 px-3.5 py-2.5 dark:border-white/10 dark:bg-white/5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-caption">
          {isRunning && activeRun ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-primary">
              <AppIcon name="progress_activity" size={14} className="animate-spin" />
              <span>
                正在测试连通性 ({activeRun.completed}/{activeRun.total})
              </span>
            </span>
          ) : (
            <span className="font-medium text-text-primary">连通性检测结果</span>
          )}
          <span className="text-text-secondary">·</span>
          <span className="font-medium text-emerald-600 dark:text-emerald-400">
            {okCount} 可用
          </span>
          <span className="text-text-secondary">·</span>
          <span className="font-medium text-rose-600 dark:text-rose-400">
            {errorCount} 不可用
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex items-center rounded-lg bg-black/[0.04] p-0.5 dark:bg-white/[0.06]">
            {(
              [
                { id: 'all', label: '全部' },
                { id: 'ok', label: '可用' },
                { id: 'error', label: '不可用' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onFilterChange(opt.id)}
                className={`rounded-md px-2 py-0.5 text-caption font-medium transition-colors ${
                  filter === opt.id
                    ? 'bg-white text-text-primary shadow-sm dark:bg-white/15'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {!isRunning && errorCount > 0 && (
            <button
              type="button"
              onClick={onRetryFailed}
          className="inline-flex h-7 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50/70 px-2 text-caption font-medium text-rose-700 transition-colors hover:bg-rose-100/80 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20"
              title="重新测试当前所有失败模型"
            >
              <AppIcon name="refresh" size={12} />
              <span>重试失败</span>
            </button>
          )}

          {!isRunning && totalTested > 0 && (
            <button
              type="button"
              onClick={onClear}
              className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-caption font-medium text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
              title="清空连通性测试结果"
            >
              <AppIcon name="close" size={12} />
              <span>清空</span>
            </button>
          )}
        </div>
      </div>

      {isRunning && (
        <div className="h-1 w-full overflow-hidden rounded-full bg-black/[0.06] dark:bg-white/10">
          <div
            className="h-full rounded-full bg-primary-fill transition-all duration-200"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}
    </div>
  )
}

interface ConnectivityToolbarControlProps {
  activeRun: AgentModelConnectivityRunInfo | null
  quickCount: number
  favoriteCount: number
  allEnabledCount: number
  onTestQuick: () => void
  onTestFavorites: () => void
  onTestAll: () => void
  onCancel: (runId?: string) => void
}

export function ConnectivityToolbarControl({
  activeRun,
  quickCount,
  favoriteCount,
  allEnabledCount,
  onTestQuick,
  onTestFavorites,
  onTestAll,
  onCancel
}: ConnectivityToolbarControlProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (e: PointerEvent): void => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  if (activeRun?.running) {
    return (
      <button
        type="button"
        onClick={() => onCancel(activeRun.runId)}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-primary/40 bg-primary-fill/10 px-3 text-label font-medium text-primary transition-colors hover:border-rose-300 hover:bg-rose-500/10 hover:text-rose-600 dark:hover:border-rose-400/40 dark:hover:text-rose-400"
        title="点击停止当前批量连通性测试"
      >
        <AppIcon name="progress_activity" size={14} className="animate-spin" />
        <span>
          测试中 {activeRun.completed}/{activeRun.total}
        </span>
        <span className="inline-flex items-center gap-0.5 rounded bg-black/5 px-1.5 py-0.5 text-tiny dark:bg-white/10">
          <AppIcon name="stop" size={12} />
          <span>停止</span>
        </span>
      </button>
    )
  }

  const disabledAll = quickCount === 0 && favoriteCount === 0 && allEnabledCount === 0

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        disabled={disabledAll}
        onClick={() => setOpen((prev) => !prev)}
        className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3 text-label font-medium text-text-secondary transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-45 dark:border-white/10 dark:bg-white/5"
        title="发起真实对话探针，验证模型是否可用及延迟"
      >
        <AppIcon name="bolt" size={14} />
        <span>测试连通性</span>
        <AppIcon
          name="expand_more"
          size={14}
          className={`transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div className="liquid-glass-menu absolute right-0 top-full z-popover mt-1.5 w-72 rounded-xl p-1.5">
          <button
            type="button"
            disabled={quickCount === 0}
            onClick={() => {
              setOpen(false)
              onTestQuick()
            }}
            className="flex w-full flex-col rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10"
          >
            <div className="flex items-center justify-between gap-2 text-label font-medium text-text-primary">
              <span>快速检测各供应商</span>
              <span className="font-mono text-caption text-text-secondary">{quickCount} 个</span>
            </div>
            <div className="mt-0.5 text-caption text-text-secondary">
              每个已启用供应商测试 1 个代表模型
            </div>
          </button>

          <button
            type="button"
            disabled={favoriteCount === 0}
            onClick={() => {
              setOpen(false)
              onTestFavorites()
            }}
            className="flex w-full flex-col rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10"
          >
            <div className="flex items-center justify-between gap-2 text-label font-medium text-text-primary">
              <span>测试默认模型集</span>
              <span className="font-mono text-caption text-text-secondary">{favoriteCount} 个</span>
            </div>
            <div className="mt-0.5 text-caption text-text-secondary">
              测试已点亮星标的常用模型
            </div>
          </button>

          <button
            type="button"
            disabled={allEnabledCount === 0}
            onClick={() => {
              setOpen(false)
              onTestAll()
            }}
            className="flex w-full flex-col rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 disabled:opacity-40 dark:hover:bg-white/10"
          >
            <div className="flex items-center justify-between gap-2 text-label font-medium text-text-primary">
              <span>测试全部已启用模型</span>
              <span className="font-mono text-caption text-text-secondary">
                {allEnabledCount} 个
              </span>
            </div>
            <div className="mt-0.5 text-caption text-text-secondary">
              并发探测所有已启用供应商的可用模型
            </div>
            {allEnabledCount > 30 && (
              <div className="mt-1 text-caption text-amber-600 dark:text-amber-400">
                模型数量较多，将发送真实探测请求并消耗少量 Token
              </div>
            )}
          </button>
        </div>
      )}
    </div>
  )
}
