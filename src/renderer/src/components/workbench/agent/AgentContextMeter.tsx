import { useEffect, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import { AgentPopover } from './AgentPopover'

export function formatTokens(value: number): string {
  if (value >= 1_000_000) {
    const millions = value / 1_000_000
    return `${millions >= 10 ? Math.round(millions) : millions.toFixed(1)}M`
  }
  if (value >= 1000) {
    const thousands = value / 1000
    return `${thousands >= 100 ? Math.round(thousands) : thousands.toFixed(1)}k`
  }
  return String(Math.max(0, Math.round(value)))
}

export function AgentContextMeter(): JSX.Element | null {
  const status = useAgentSessionStore((s) => s.sessionStatus)
  const snapshotStats = useAgentSessionStore((s) => s.snapshot?.stats ?? null)
  const snapshotContext = useAgentSessionStore((s) => s.snapshot?.context ?? null)
  const isCompacting = useAgentSessionStore((s) => s.isCompacting)
  const isRunning = useAgentSessionStore((s) => s.isRunning)
  const compact = useAgentSessionStore((s) => s.compact)
  const currentSessionId = useAgentSessionStore((s) => s.currentSessionId)
  const hasMessages = useAgentSessionStore((s) => s.messages.length > 0)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    setOpen(false)
  }, [currentSessionId])

  // 新建会话草稿态（尚未产生会话）不渲染上下文仪表
  if (!currentSessionId) return null

  const stats = status ? status.stats : snapshotStats
  const cost = stats?.cost ?? 0
  const context = status ? status.context : snapshotContext
  const compaction = status?.compaction ?? null
  const tokens = context?.tokens ?? null
  const percent = context?.percent ?? null
  const known = tokens !== null && percent !== null
  const percentRounded = known ? Math.round(percent) : null

  // 新会话未开始时不渲染
  if (!context || !context.contextWindow) return null
  if ((stats?.total ?? 0) === 0 && ((known && tokens === 0) || !hasMessages)) return null

  const level =
    percentRounded !== null && percentRounded > 90
      ? 'high'
      : percentRounded !== null && percentRounded > 70
        ? 'medium'
        : 'low'

  const strokeColor =
    level === 'high'
      ? 'text-danger'
      : level === 'medium'
        ? 'text-warning'
        : 'text-primary'

  // 圆环周长计算 (半径 r = 7, 周长 C = 2 * PI * 7 ≈ 43.98)
  const radius = 7
  const circumference = 2 * Math.PI * radius
  const clampedPercent = percentRounded !== null ? Math.min(100, Math.max(percentRounded > 0 ? 3 : 0, percentRounded)) : 0
  const dashOffset = circumference * (1 - clampedPercent / 100)

  const titleText = known
    ? `上下文占用 ${percentRounded}% (${formatTokens(tokens)} / ${formatTokens(context.contextWindow)})`
    : '上下文占用将在下次模型响应后更新'

  return (
    <div className="relative inline-flex items-center">
      {/* 极简圆圈触发器：仅通过圆圈占比展示上下文占用，点击打开详情菜单 */}
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`w-7 h-7 rounded-full flex items-center justify-center hover:bg-surface-active transition-colors cursor-pointer group ${isCompacting ? 'animate-pulse' : ''}`}
        title={titleText}
      >
        <svg
          className={`w-4 h-4 transform -rotate-90 ${isCompacting ? 'animate-spin' : ''}`}
          viewBox="0 0 20 20"
        >
          <circle
            cx="10"
            cy="10"
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            className="text-border-subtle"
          />
          {known && clampedPercent > 0 && (
            <circle
              cx="10"
              cy="10"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              className={`transition-all duration-300 ${strokeColor}`}
            />
          )}
        </svg>
      </button>

      {/* 点击后直接在圆圈上方弹出的详情菜单 */}
      <AgentPopover
        open={open}
        onClose={() => setOpen(false)}
        align="right"
        className="w-72 max-w-[calc(100vw-48px)]"
      >
        <div className="flex flex-col text-label w-full select-none bg-surface-solid">
          <div className="px-3.5 py-2.5 border-b border-border-subtle flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-semibold text-fg-secondary text-label">
              <AppIcon name="speed" size={14} className="text-primary" />
              <span>上下文与用量</span>
            </div>
            {known && (
              <span
                className={`px-1.5 py-0.5 rounded-full text-tiny font-semibold ${
                  isCompacting
                    ? 'bg-info/10 text-info'
                    : percentRounded! > 90
                    ? 'bg-danger/10 text-danger'
                    : percentRounded! > 70
                    ? 'bg-warning-tint/10 text-warning'
                    : 'bg-primary-fill/10 text-primary'
                }`}
              >
                {isCompacting ? '压缩中…' : `${percentRounded}% 已用`}
              </span>
            )}
          </div>

          <div className="p-3 space-y-3">
            {known ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-label">
                  <span className="text-fg-muted">窗口占用</span>
                  <span className="font-mono text-fg-primary font-medium">
                    {formatTokens(tokens)} / {formatTokens(context.contextWindow)}
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-surface-hover overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${
                      percentRounded! > 90 ? 'bg-danger-fill' : percentRounded! > 70 ? 'bg-warning-fill' : 'bg-primary-fill'
                    }`}
                    style={{ width: `${Math.min(100, Math.max(1, percentRounded!))}%` }}
                  />
                </div>
              </div>
            ) : (
              <div className="text-fg-muted leading-relaxed text-label py-1">
                上下文占用将在下次模型响应后更新
              </div>
            )}

            {compaction && (
              <div className="flex items-center justify-between text-label text-fg-secondary">
                <span>上下文压缩</span>
                <button
                  type="button"
                  disabled={isCompacting || !currentSessionId}
                  onClick={() => void compact()}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-label font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors ${
                    compaction.manualPending
                      ? 'text-warning hover:bg-warning-tint/10'
                      : 'text-primary hover:bg-primary-fill/10'
                  }`}
                  title={
                    isCompacting
                      ? '压缩进行中'
                      : compaction.manualPending
                        ? '已排队，任务结束后自动压缩；点击取消'
                        : isRunning
                          ? '任务结束后自动压缩，不打断当前回合'
                          : '立即压缩上下文'
                  }
                >
                  <AppIcon name="compress_horizontal" size={12} />
                  {isCompacting
                    ? '压缩中…'
                    : compaction.manualPending
                      ? '已排队 · 点击取消'
                      : isRunning
                        ? '结束后压缩'
                        : '立即压缩'}
                </button>
              </div>
            )}

            {stats && (
              <div className="p-2.5 rounded-lg bg-surface-subtle border border-border-subtle space-y-1.5 text-label">
                <div className="flex items-center justify-between text-fg-secondary">
                  <span>累计输入</span>
                  <span className="font-mono text-fg-primary">{formatTokens(stats.input)}</span>
                </div>
                <div className="flex items-center justify-between text-fg-secondary">
                  <span>累计输出</span>
                  <span className="font-mono text-fg-primary">{formatTokens(stats.output)}</span>
                </div>
                <div className="flex items-center justify-between text-fg-secondary">
                  <span>缓存读 / 写</span>
                  <span className="font-mono text-fg-primary">
                    {formatTokens(stats.cacheRead)} / {formatTokens(stats.cacheWrite)}
                  </span>
                </div>
                <div className="pt-1.5 border-t border-border-subtle flex items-center justify-between text-fg-secondary font-medium">
                  <span>预估成本</span>
                  <span className="font-mono text-fg-primary font-semibold">
                    {cost > 0 ? `$${cost.toFixed(4)}` : '未计费'}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </AgentPopover>
    </div>
  )
}
