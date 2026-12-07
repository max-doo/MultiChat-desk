/**
 * Worker UI 共享元素：状态视觉、类型徽章、用量格式化。
 * WorkerCard / WorkerTranscriptDrawer / WorkerFleetIndicator 三件套共用，
 * 避免三处各写一套导致的视觉漂移。
 */
import type { WorkerRecord, WorkerStatus, WorkerType } from '../../../../../shared/types/subagent'
import { isReadOnlyWorkerType } from '../../../../../shared/types/subagent'

/** 状态视觉描述：图标名 + 颜色类 + 是否旋转 + 可访问标签。 */
export interface WorkerStatusVisual {
  icon: string
  className: string
  spin: boolean
  label: string
}

export function workerStatusVisual(worker: Pick<WorkerRecord, 'status' | 'turnBudget' | 'pendingQuestion'>): WorkerStatusVisual {
  const exhausted = worker.turnBudget?.phase === 'exhausted'
  switch (worker.status as WorkerStatus) {
    case 'running':
      return { icon: 'progress_activity', className: 'text-primary', spin: true, label: '运行中' }
    case 'queued':
      return { icon: 'schedule', className: 'text-slate-400', spin: false, label: '排队中' }
    case 'completed':
      return { icon: 'check', className: 'text-emerald-600', spin: false, label: '已完成' }
    case 'error':
      return { icon: 'error', className: 'text-red-500', spin: false, label: '出错' }
    case 'stopped':
      return { icon: 'stop', className: 'text-slate-500', spin: false, label: '已停止' }
    case 'aborted':
      return exhausted
        ? { icon: 'warning', className: 'text-amber-500', spin: false, label: '已达 turn 上限' }
        : { icon: 'close', className: 'text-red-500', spin: false, label: '已中止' }
    default:
      return { icon: 'help', className: 'text-slate-400', spin: false, label: '未知' }
  }
}

/**
 * 类型徽章：只读类型（scout/reviewer/oracle）空心描边，
 * 可写类型（worker/general）浅色填充——形状与填充差异是主要区分手段，不依赖颜色单通道。
 */
export function WorkerTypeBadge({ type }: { type: WorkerType }): JSX.Element {
  const readOnly = isReadOnlyWorkerType(type)
  const cls = readOnly
    ? 'border border-slate-300 text-slate-500 bg-transparent dark:border-slate-600 dark:text-slate-400'
    : 'border border-transparent bg-blue-50 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
  return (
    <span className={`px-1.5 py-px rounded text-tiny leading-4 font-medium shrink-0 select-none ${cls}`}>
      {type}
    </span>
  )
}

/** token 计数紧凑格式：1234 -> 1.2k，与方案 UI 稿一致。 */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count)
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`
  if (count < 1000000) return `${Math.round(count / 1000)}k`
  return `${(count / 1000000).toFixed(1)}M`
}

/** 耗时紧凑格式：12.3s / 2m17s。 */
export function formatDurationMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return `${m}m${s > 0 ? `${s}s` : ''}`
}

/** 单条用量统计串：5/30轮 · 7工具 · 12.4k · 12.3s（缺省项自动省略）。 */
export function formatWorkerStats(worker: Pick<WorkerRecord, 'turnBudget' | 'usage' | 'startedAt' | 'completedAt' | 'status' | 'durationMs'>): string {
  const parts: string[] = []
  const budget = worker.turnBudget
  if (budget && budget.used > 0) {
    // 运行/排队中展示预算分母（5/30轮，预算消耗是实时约束）；
    // 终态省略分母（8轮，事后回看分母不再携带决策信息，省下的宽度给 description）。
    const active = worker.status === 'running' || worker.status === 'queued'
    parts.push(active && budget.maxTurns ? `${budget.used}/${budget.maxTurns}轮` : `${budget.used}轮`)
  }
  if (worker.usage.toolUses > 0) parts.push(`${worker.usage.toolUses}工具`)
  const totalTokens = worker.usage.input + worker.usage.output + worker.usage.cacheWrite
  if (totalTokens > 0) parts.push(formatTokens(totalTokens))
  // 耗时两源：活记录按时间戳差值；冻结恢复记录直接携带 durationMs——
  // 跨重启后真实 startedAt 不可知，details 里的 durationMs 是唯一事实。
  if (worker.durationMs !== undefined) {
    parts.push(formatDurationMs(worker.durationMs))
  } else if (worker.completedAt !== undefined && worker.startedAt > 0) {
    parts.push(formatDurationMs(Math.max(0, worker.completedAt - worker.startedAt)))
  }
  return parts.join(' · ')
}

/** 状态专属小标签（排队中 / turn 上限 / 提问挂起），紧凑行右侧或统计串后展示。 */
export function WorkerStateTag({ worker }: { worker: Pick<WorkerRecord, 'status' | 'turnBudget' | 'pendingQuestion'> }): JSX.Element | null {
  if (worker.status === 'queued') {
    return <span className="text-tiny text-slate-400 shrink-0">排队中</span>
  }
  if (worker.turnBudget?.phase === 'exhausted') {
    return <span className="text-tiny text-amber-600 dark:text-amber-400 shrink-0">已达 turn 上限</span>
  }
  return null
}
