/**
 * SubagentWorkerGroup —— 消息流内的子 Agent 聚合卡片。
 *
 * 同一次主 Agent 回合里派发的多个 subagent 工具调用合并为一张卡片：
 * 头部一行摘要（运行中数量 / 完成态 + 耗时），展开后每个 Worker 占一行，
 * 点击行打开 WorkerTranscriptDrawer 查看该 Worker 的完整对话过程。
 *
 * 展示位唯一：Worker 状态只在消息流的这张卡片里呈现，输入框上方不再重复
 * 渲染后台 Worker 列表。卡片随消息流持久存在——Worker 全部完成后仍留在原位，
 * 作为这一轮派发的归档记录。
 *
 * 记录关联沿用 SubagentWorkerCard 的三级回退（toolCallId → details.workerId →
 * 结果文本正则），实时记录缺失时用 part.args 合成静态行，保证运行期与跨重启
 * 冻结态都能显示。
 */
import { memo, useCallback, useMemo, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import type { PiContentPart } from '../../../types/agent'
import type { WorkerRecord } from '../../../../../shared/types/subagent'
import { isWorkerActive } from '../../../../../shared/types/subagent'
import { useAgentSessionStore, useAgentSessionApi } from '../../../store/agentSessionStore'
import {
  extractWorkerIdFromResult,
  synthesizeRecord
} from './SubagentWorkerCard'
import { WorkerStateTag, WorkerTypeBadge, formatDurationMs, formatWorkerStats, workerStatusVisual } from './workerShared'

export interface SubagentWorkerGroupProps {
  parts: PiContentPart[]
  isRunning?: boolean
}

/** 单个 Worker 的展示记录：实时记录优先，缺失时用 part 合成静态行。 */
interface GroupEntry {
  key: string
  record: WorkerRecord
  live: boolean
}

export const SubagentWorkerGroup = memo(function SubagentWorkerGroup({
  parts,
  isRunning = false
}: SubagentWorkerGroupProps): JSX.Element | null {
  const store = useAgentSessionApi()
  const [expanded, setExpanded] = useState(false)

  // 每个 part 的 workerId 解析（结果未回时为空，靠 toolCallId 关联实时记录）。
  const resultIds = useMemo(() => parts.map((part) => extractWorkerIdFromResult(part.result)), [parts])

  // 订阅 workers 切片：任一关联记录变化即重算（本卡片是聚合体，无法像单卡片
  // 那样精确订阅单条记录；一个回合内的 Worker 数量有界，重渲染成本可控）。
  const workers = useAgentSessionStore((s) => s.workers)

  const entries = useMemo<GroupEntry[]>(() => {
    return parts.map((part, index) => {
      const resultWorkerId = resultIds[index]
      let live: WorkerRecord | undefined
      if (part.toolCallId) {
        for (const record of Object.values(workers)) {
          if (record.toolCallId === part.toolCallId) {
            live = record
            break
          }
        }
      }
      if (!live && resultWorkerId) live = workers[resultWorkerId]
      const fallbackId = resultWorkerId ?? part.toolCallId ?? `wk-unknown-${index}`
      return {
        key: part.toolCallId ?? fallbackId,
        record: live ?? synthesizeRecord(part, fallbackId, isRunning),
        live: live !== undefined
      }
    })
  }, [parts, resultIds, workers, isRunning])

  const handleOpen = useCallback(
    (workerId: string) => {
      store.getState().openWorkerDrawer(workerId)
    },
    [store]
  )

  if (entries.length === 0) return null

  const runningCount = entries.filter((entry) => isWorkerActive(entry.record)).length
  const allDone = runningCount === 0
  const total = entries.length

  // 耗时：取已完成条目中最长的单条耗时，聚合到头部作为这一轮派发的耗时观感。
  const longestMs = entries.reduce((max, entry) => {
    const record = entry.record
    const ms =
      record.durationMs ??
      (record.completedAt !== undefined && record.startedAt > 0
        ? Math.max(0, record.completedAt - record.startedAt)
        : 0)
    return ms > max ? ms : max
  }, 0)

  const firstActive = entries.find((entry) => isWorkerActive(entry.record))
  const headline = allDone
    ? `${total} 个子 Agent 已完成`
    : `${runningCount} 个子 Agent 运行中`

  return (
    <div className="my-1.5 rounded-xl border border-slate-200/80 bg-white/85 shadow-sm text-label select-none dark:border-slate-700/60 dark:bg-slate-900/60">
      <button
        type="button"
        className="w-full flex items-center gap-2 px-2.5 py-2 text-left rounded-xl hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
      >
        <AppIcon
          name={allDone ? 'check' : 'progress_activity'}
          size={15}
          className={`shrink-0 ${allDone ? 'text-emerald-600 dark:text-emerald-400' : 'text-primary animate-spin'}`}
        />
        <span className="shrink-0 text-label font-medium text-text-primary">{headline}</span>
        {firstActive && (
          <span className="min-w-0 flex-1 truncate text-caption text-text-secondary">
            {firstActive.record.currentActivity ?? workerStatusVisual(firstActive.record).label}
          </span>
        )}
        {longestMs > 0 && (
          <span className="shrink-0 text-caption text-text-secondary tabular-nums">
            {formatDurationMs(longestMs)}
          </span>
        )}
        <AppIcon
          name="arrow_drop_down"
          size={16}
          className={`shrink-0 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`}
        />
      </button>

      {expanded && (
        <div className="border-t border-slate-100 dark:border-slate-800">
          {entries.map((entry) => {
            const record = entry.record
            const visual = workerStatusVisual(record)
            const active = isWorkerActive(record)
            const stats = formatWorkerStats(record)
            // 模型 id 并入统计串首段：窄面板下截断先吃掉尾段，模型作为首段存活。
            const statsText = [record.model?.modelId, stats].filter(Boolean).join(' · ')
            // 抽屉只对有实时记录的 Worker 可用；冻结态（跨重启/父会话销毁）没有
            // transcript 入口，此时不渲染按钮语义，避免点击后静默无响应。
            const canOpen = entry.live
            if (!canOpen) {
              return (
                <div
                  key={entry.key}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left border-t border-slate-100/70 first:border-t-0 dark:border-slate-800/70"
                >
                  <AppIcon
                    name={visual.icon}
                    size={13}
                    className={`${visual.className} ${visual.spin ? 'animate-spin' : ''} shrink-0`}
                    title={visual.label}
                  />
                  <WorkerTypeBadge type={record.type} />
                  <span className="min-w-0 flex-1 truncate text-caption font-medium text-text-primary">
                    {record.description}
                  </span>
                  {statsText && (
                    <span
                      className="shrink min-w-0 truncate text-caption text-text-secondary tabular-nums"
                      title={record.model ? `${record.model.providerId}/${record.model.modelId}` : undefined}
                    >
                      {statsText}
                    </span>
                  )}
                  <WorkerStateTag worker={record} />
                </div>
              )
            }
            return (
              <button
                key={entry.key}
                type="button"
                onClick={() => handleOpen(record.id)}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left border-t border-slate-100/70 first:border-t-0 hover:bg-slate-50/70 dark:border-slate-800/70 dark:hover:bg-slate-800/40 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
                title="点击查看该子 Agent 的完整对话过程"
              >
                <AppIcon
                  name={visual.icon}
                  size={13}
                  className={`${visual.className} ${visual.spin ? 'animate-spin' : ''} shrink-0`}
                  title={visual.label}
                />
                <WorkerTypeBadge type={record.type} />
                <span className="min-w-0 flex-1 truncate text-caption font-medium text-text-primary">
                  {record.description}
                </span>
                {statsText && (
                  <span
                    className="shrink min-w-0 truncate text-caption text-text-secondary tabular-nums"
                    title={record.model ? `${record.model.providerId}/${record.model.modelId}` : undefined}
                  >
                    {statsText}
                  </span>
                )}
                {active && (
                  <span className="shrink-0 max-w-[38%] truncate text-caption text-text-secondary">
                    {record.currentActivity ?? visual.label}
                  </span>
                )}
                <WorkerStateTag worker={record} />
                <AppIcon name="chevron_right" size={15} className="shrink-0 text-slate-400" />
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
})
