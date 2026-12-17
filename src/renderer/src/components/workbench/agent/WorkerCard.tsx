/**
 * WorkerCard —— 会话流内联 Worker 卡片（方案 7.1）。
 *
 * 数据流契约（接入层实现方请遵守）：
 * - `worker` 由 store 的 WorkerRecord 切片驱动，运行中经 agent:worker-changed 心跳刷新；
 *   卡片自身不做任何轮询或 IPC。
 * - `frozen` 表示跨重启/父会话已销毁的冻结态：结果文本（若有）仍可展开，
 *   但查看过程/转向/停止/续跑全部隐藏（首版不做跨重启过程回放）。
 * - 操作回调全部为可选注入；未注入的按钮不渲染。查看过程通常注入打开
 *   WorkerTranscriptDrawer 的动作；转向/停止/续跑注入 IPC 调用 + store 回写。
 * - 提问挂起（pendingQuestion 非空）是派生态：摘要区顶部显著展示问题，
 *   由接入层决定续跑按钮的文案与预填（worker-resume 用于作答）。
 */
import { memo, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import type { WorkerRecord } from '../../../../../shared/types/subagent'
import { isWorkerActive, isWorkerAwaitingAnswer } from '../../../../../shared/types/subagent'
import { MarkdownRenderer } from './MarkdownRenderer'
import { WorkerStateTag, WorkerTypeBadge, formatWorkerStats, workerStatusVisual } from './workerShared'
import { useAppearanceStore } from '../../../store/appearanceStore'

export interface WorkerCardProps {
  worker: WorkerRecord
  /** 冻结态（跨重启/父会话销毁）：操作按钮全部隐藏，仅静态展示与结果展开。 */
  frozen?: boolean
  /** 会话 cwd：MarkdownRenderer 的 inline 文件 chip 解析基准。 */
  cwd?: string
  /** 打开 WorkerTranscriptDrawer 查看完整过程。 */
  onViewTranscript?: (workerId: string) => void
  /** 转向（运行中）：通常打开抽屉并聚焦转向输入框。 */
  onSteer?: (workerId: string) => void
  /** 停止（运行中/排队中）。 */
  onAbort?: (workerId: string) => void
  /** 续跑（已结束且可 resume；提问挂起时用于作答）。续跑必须携带新 prompt，
   *  因此回调第二参为用户输入的续跑指令。 */
  onResume?: (workerId: string, prompt: string) => void
}

function canResume(worker: WorkerRecord, frozen: boolean): boolean {
  if (frozen || worker.sessionReleased) return false
  return !isWorkerActive(worker)
}

export const WorkerCard = memo(function WorkerCard({
  worker,
  frozen = false,
  cwd,
  onViewTranscript,
  onSteer,
  onAbort,
  onResume
}: WorkerCardProps): JSX.Element {
  const appTheme = useAppearanceStore((state) => state.resolvedTheme)
  const [expanded, setExpanded] = useState(false)
  const visual = workerStatusVisual(worker)
  const active = isWorkerActive(worker)
  const awaiting = isWorkerAwaitingAnswer(worker)
  const resumable = canResume(worker, frozen)
  const stats = formatWorkerStats(worker)
  // 模型 id 并入统计串最前段：与统计同为次级元数据共用 shrink/truncate 收缩语义，
  // 窄面板下截断先吃掉统计尾段、模型作为首段存活，不侵占 description 宽度预算。
  const statsText = [worker.model?.modelId, stats].filter(Boolean).join(' · ')
  const running = worker.status === 'running'

  const showSteer = !frozen && running && onSteer !== undefined
  const showAbort = !frozen && active && onAbort !== undefined
  const showResume = resumable && onResume !== undefined
  const showTranscript = !frozen && onViewTranscript !== undefined
  const hasActions = showSteer || showAbort || showResume || showTranscript
  const hasExpandableContent =
    worker.result !== undefined || worker.error !== undefined || worker.updates.length > 0 || awaiting
  const canExpand = hasExpandableContent || hasActions
  // 运行中/排队中且非冻结态：点击卡片直接打开右侧过程抽屉，不再折叠在无摘要的卡片内。
  const directOpenTranscript = active && !frozen && onViewTranscript !== undefined
  const isCardClickable = directOpenTranscript || canExpand
  const [resumeOpen, setResumeOpen] = useState(false)
  const [resumeDraft, setResumeDraft] = useState('')

  const handleCardHeaderClick = (): void => {
    if (directOpenTranscript) {
      onViewTranscript(worker.id)
      return
    }
    if (canExpand) setExpanded((v) => !v)
  }

  const submitResume = (): void => {
    const text = resumeDraft.trim()
    if (!text) return
    onResume?.(worker.id, text)
    setResumeDraft('')
    setResumeOpen(false)
  }

  return (
    <div className="my-1.5 rounded-xl border border-slate-200/80 bg-white/85 shadow-sm text-label select-none dark:border-slate-700/60 dark:bg-slate-900/60">
      {/* 紧凑行（含运行中固定第二行）：主按钮与独立停止按钮兄弟并排，不嵌套 button */}
      <div className="flex items-start">
        <button
          type="button"
          className={`flex-1 min-w-0 px-2.5 py-2 text-left rounded-xl focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 ${
            isCardClickable
              ? 'cursor-pointer hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors'
              : ''
          }`}
          onClick={handleCardHeaderClick}
          aria-expanded={directOpenTranscript ? undefined : expanded}
          title={directOpenTranscript ? '点击查看实时过程' : undefined}
        >
          <div className="flex items-center gap-2">
            <AppIcon
              name={visual.icon}
              size={15}
              className={`${visual.className} ${visual.spin ? 'animate-spin' : ''} shrink-0`}
              title={visual.label}
            />
            <WorkerTypeBadge type={worker.type} />
            <span className="min-w-0 flex-1 truncate text-text-primary font-medium">
              {worker.description}
            </span>
            {/* 窄面板契约：description 是卡片第一信息。flex-basis:0 的 flex-1 在 flexbox
                收缩算法中先被压零；统计串 shrink+min-w-0+truncate 后收缩全部由它吸收，
                description 始终保有徽章之外的剩余宽度。 */}
            {statsText && (
              <span
                className="shrink min-w-0 truncate text-caption text-text-secondary tabular-nums"
                title={worker.model ? `${worker.model.providerId}/${worker.model.modelId}` : undefined}
              >
                {statsText}
              </span>
            )}
            <WorkerStateTag worker={worker} />
            {directOpenTranscript ? (
              <AppIcon name="chevron_right" size={16} className="shrink-0 text-slate-400" />
            ) : canExpand ? (
              <AppIcon
                name="arrow_drop_down"
                size={16}
                className={`shrink-0 text-slate-400 transition-transform ${expanded ? 'rotate-180' : ''}`}
              />
            ) : null}
          </div>

          {/* 运行中固定第二行槽位：避免活动文本出现/清空时卡片高度反复跳变 */}
          {running && (
            <div className="mt-1 pl-6 truncate text-caption text-text-secondary">
              ⎿ {worker.currentActivity || '思考中…'}
            </div>
          )}
        </button>

        {showAbort && (
          <button
            type="button"
            onClick={() => onAbort?.(worker.id)}
            className="mt-1.5 mr-1.5 p-1 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors shrink-0"
            title="停止 Worker"
            aria-label="停止 Worker"
          >
            <AppIcon name="stop" size={14} />
          </button>
        )}
      </div>

      {/* 摘要区 */}
      {!directOpenTranscript && expanded && canExpand && (
        <div className="px-3 pb-2.5 pt-1 border-t border-slate-100 dark:border-slate-800">
          {awaiting && (
            <div className="mt-1.5 p-2 rounded-lg border border-blue-200/80 bg-blue-50/70 dark:border-blue-500/25 dark:bg-blue-500/10">
              <div className="flex items-center gap-1.5 text-caption font-medium text-blue-700 dark:text-blue-300">
                <AppIcon name="help" size={13} />
                等待回答
              </div>
              <div className="mt-1 text-label text-text-primary whitespace-pre-wrap leading-relaxed">
                {worker.pendingQuestion}
              </div>
            </div>
          )}

          {worker.updates.length > 0 && (
            <div className="mt-2 space-y-1.5">
              {worker.updates.map((update, idx) => (
                <div
                  key={`${update.at}:${idx}`}
                  className="pl-2 border-l-2 border-slate-200 dark:border-slate-700 text-caption text-text-secondary leading-relaxed"
                >
                  {update.message}
                </div>
              ))}
            </div>
          )}

          {worker.error !== undefined && worker.error.length > 0 && (
            <div className="mt-2 text-caption text-red-600 dark:text-red-400 whitespace-pre-wrap">
              {worker.error}
            </div>
          )}

          {worker.result !== undefined && worker.result.length > 0 && (
            <div className="mt-2 text-body">
              <MarkdownRenderer content={worker.result} theme={appTheme} cwd={cwd} />
            </div>
          )}

          {hasActions && (
            <div className="mt-2.5 flex items-center gap-1.5">
              {showTranscript && (
                <WorkerCardButton icon="visibility" label="查看过程" onClick={() => onViewTranscript?.(worker.id)} />
              )}
              {showSteer && (
                <WorkerCardButton icon="send" label="转向" onClick={() => onSteer?.(worker.id)} />
              )}
              {showAbort && (
                <WorkerCardButton icon="stop" label="停止" danger onClick={() => onAbort?.(worker.id)} />
              )}
              {showResume && (
                <WorkerCardButton
                  icon="refresh"
                  label={awaiting ? '作答续跑' : '续跑'}
                  primary={awaiting}
                  onClick={() => setResumeOpen((v) => !v)}
                />
              )}
            </div>
          )}

          {showResume && resumeOpen && (
            <div className="mt-2 flex items-end gap-1.5">
              <textarea
                value={resumeDraft}
                onChange={(e) => setResumeDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    submitResume()
                  }
                  if (e.key === 'Escape') setResumeOpen(false)
                }}
                rows={2}
                autoFocus
                placeholder={awaiting ? '回答 Worker 的问题…' : '续跑指令…'}
                className="flex-1 resize-none px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-label text-text-primary placeholder:text-slate-400 focus:outline-none focus:border-primary/50 dark:border-slate-700 dark:bg-slate-900"
              />
              <button
                type="button"
                onClick={submitResume}
                disabled={!resumeDraft.trim()}
                className="p-1.5 rounded-lg text-primary hover:bg-primary-fill/10 disabled:text-slate-300 disabled:hover:bg-transparent dark:disabled:text-slate-600"
                title="发送"
              >
                <AppIcon name="send" size={15} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
})

function WorkerCardButton({
  icon,
  label,
  onClick,
  danger = false,
  primary = false
}: {
  icon: string
  label: string
  onClick: () => void
  danger?: boolean
  primary?: boolean
}): JSX.Element {
  const cls = primary
    ? 'border-primary/40 bg-primary-fill/10 text-primary hover:bg-primary-fill/15'
    : danger
      ? 'border-slate-200 text-red-600 hover:bg-red-50 dark:border-slate-700 dark:text-red-400 dark:hover:bg-red-500/10'
      : 'border-slate-200 text-text-secondary hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800'
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className={`flex items-center gap-1 px-2 py-1 rounded-lg border text-caption transition-colors ${cls}`}
    >
      <AppIcon name={icon} size={12} />
      {label}
    </button>
  )
}
