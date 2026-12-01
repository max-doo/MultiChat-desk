/**
 * WorkerFleetIndicator —— 后台 Worker 活动指示（方案 7.3 首版降级实现）。
 *
 * 数据流契约（接入层实现方请遵守）：
 * - `workers` 为当前父会话名下**处于 queued/running 的后台** Worker 列表
 *   （接入层负责按 isBackground + 状态过滤、按 startedAt 排序）；
 *   前台 Worker 不进入本组件——它就在当前消息流里实时可见。
 * - 列表为空时组件返回 null，不占用布局。
 * - 点击条目回调打开对应 WorkerTranscriptDrawer。
 */
import { memo, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import type { WorkerRecord } from '../../../../../shared/types/subagent'
import { WorkerTypeBadge, workerStatusVisual } from './workerShared'

export interface WorkerFleetIndicatorProps {
  /** 活动后台 Worker（queued/running），已按 startedAt 升序。 */
  workers: WorkerRecord[]
  /** 点击条目打开对应 Worker 的过程抽屉。 */
  onOpenTranscript?: (workerId: string) => void
}

export const WorkerFleetIndicator = memo(function WorkerFleetIndicator({
  workers,
  onOpenTranscript
}: WorkerFleetIndicatorProps): JSX.Element | null {
  const [expanded, setExpanded] = useState(false)

  if (workers.length === 0) return null

  const runningCount = workers.filter((w) => w.status === 'running').length
  const queuedCount = workers.length - runningCount
  const first = workers[0]
  const firstActivity = first.currentActivity ?? workerStatusVisual(first).label

  return (
    <div className="mx-2 mb-1.5 rounded-xl border border-slate-200/80 bg-white/90 shadow-sm text-label select-none dark:border-slate-700/60 dark:bg-slate-900/80">
      <button
        type="button"
        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left rounded-xl focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <AppIcon name="progress_activity" size={14} className="animate-spin text-primary shrink-0" />
        <span className="shrink-0 text-caption font-medium text-text-primary">
          {runningCount} 个后台 Worker 运行中{queuedCount > 0 ? ` · ${queuedCount} 排队` : ''}
        </span>
        <span className="min-w-0 flex-1 truncate text-caption text-text-secondary">
          {firstActivity}
        </span>
        <AppIcon
          name="arrow_drop_down"
          size={15}
          className={`shrink-0 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`}
        />
      </button>

      {expanded && (
        <div className="px-1.5 pb-1.5 border-t border-slate-100 dark:border-slate-800">
          {workers.map((worker) => {
            const visual = workerStatusVisual(worker)
            const activity = worker.currentActivity ?? visual.label
            return (
              <button
                key={worker.id}
                type="button"
                onClick={() => onOpenTranscript?.(worker.id)}
                className="mt-1 w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left hover:bg-slate-50 dark:hover:bg-slate-800/70 transition-colors"
              >
                <AppIcon
                  name={visual.icon}
                  size={13}
                  className={`${visual.className} ${visual.spin ? 'animate-spin' : ''} shrink-0`}
                />
                <WorkerTypeBadge type={worker.type} />
                <span className="shrink-0 max-w-[40%] truncate text-caption font-medium text-text-primary">
                  {worker.description}
                </span>
                <span className="min-w-0 flex-1 truncate text-caption text-text-secondary">
                  {activity}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
})
