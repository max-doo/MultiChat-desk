import { useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import type { AgentApprovalRequest } from '../../../types/agent'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import { WorkerTypeBadge } from './workerShared'

interface ApprovalCardProps {
  request: AgentApprovalRequest
}

/**
 * 权限审批卡。信息层级按非程序员决策顺序组织：会发生什么（人话）→
 * 为什么需要确认 → 受影响位置 → 技术细节（命令原文，默认折叠）。
 * 无 narration 的旧请求回退为 reason + 原文直显。
 */
export function ApprovalCard({ request }: ApprovalCardProps): JSX.Element {
  const resolveApproval = useAgentSessionStore((s) => s.resolveApproval)
  const [showDetail, setShowDetail] = useState(false)
  const narration = request.narration

  const commandOrDetail = (() => {
    if (typeof request.args === 'string') return request.args
    if (request.args && typeof request.args === 'object') {
      const obj = request.args as Record<string, unknown>
      if (typeof obj.command === 'string') return obj.command
      if (typeof obj.path === 'string') return `文件: ${obj.path}`
      return JSON.stringify(request.args)
    }
    return ''
  })()

  // "总是允许"按命令头自动生成模式，不向用户暴露 glob 语法。
  const autoPattern = (() => {
    if (request.args && typeof request.args === 'object') {
      const obj = request.args as Record<string, unknown>
      if (typeof obj.command === 'string') {
        const firstWord = obj.command.trim().split(/\s+/)[0]
        return firstWord ? `${firstWord} *` : '*'
      }
    }
    return '**'
  })()

  return (
    <div className="my-2 p-3 rounded-xl border border-amber-300/80 bg-amber-50/70 text-text-primary shadow-sm text-label select-none dark:border-amber-500/30 dark:bg-amber-950/30">
      <div className="flex items-start gap-2.5">
        <div className="p-1 rounded-md bg-amber-200/80 text-amber-800 shrink-0 mt-0.5 dark:bg-amber-500/20 dark:text-amber-300">
          <AppIcon name="shield_alert" size={16} />
        </div>
        <div className="min-w-0 flex-1">
          {/* Worker 归因头（方案 7.4）：审批来自子会话时显著标注，主会话审批无此行 */}
          {request.workerMeta && (
            <div className="mb-1 flex items-center gap-1.5 text-caption text-text-secondary">
              <WorkerTypeBadge type={request.workerMeta.type} />
              <span className="min-w-0 truncate">来自 {request.workerMeta.description}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-text-primary">
              需要你的确认
              {narration && (
                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-normal text-tiny dark:bg-amber-500/20 dark:text-amber-300">
                  {narration.categoryLabel}
                </span>
              )}
            </span>
          </div>

          {narration ? (
            <>
              <div className="mt-1.5 text-body text-text-primary leading-relaxed">
                {narration.headline}
              </div>
              <div className="text-caption text-text-secondary mt-1 leading-relaxed">
                {narration.consequence}
              </div>
              {narration.facts.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {narration.facts.map((fact) => (
                    <span
                      key={fact}
                      className="px-1.5 py-0.5 rounded bg-white/80 border border-amber-200/60 text-caption text-text-secondary dark:bg-gray-900/60 dark:border-amber-500/20"
                    >
                      {fact}
                    </span>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="text-caption text-text-secondary mt-1 leading-relaxed">
              {request.reason || '受限模式下需要确认方可执行该操作'}
            </div>
          )}

          {/* 审批模型的影响分析：仅在模型裁决"不确定转人工"时存在。
              解释者是 reasoning-blind 的审批模型而非执行 agent——不受 agent
              自我辩护影响，但仍是模型输出，必须明确标注来源与不确定性。 */}
          {request.modelExplanation && (
            <div className="mt-2 rounded-lg border border-sky-200/80 bg-sky-50/80 px-2.5 py-2 dark:border-sky-500/25 dark:bg-sky-500/10">
              <div className="flex items-center gap-1 text-caption font-medium text-sky-700 dark:text-sky-300">
                <AppIcon name="auto_awesome" size={12} className="shrink-0" />
                <span>审批模型分析</span>
              </div>
              <div className="mt-1 text-caption text-text-primary leading-relaxed select-text">
                {request.modelExplanation}
              </div>
            </div>
          )}

          {commandOrDetail && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setShowDetail(!showDetail)}
                className="flex items-center gap-0.5 text-caption text-text-secondary hover:text-text-primary transition-colors"
              >
                <AppIcon
                  name="expand_more"
                  size={12}
                  className={`transition-transform ${showDetail ? 'rotate-180' : ''}`}
                />
                <span>查看命令内容</span>
              </button>
              {showDetail && (
                <div className="mt-1 p-2 rounded bg-white/90 border border-amber-200/60 font-mono text-caption text-text-primary break-all select-text dark:bg-gray-900/70 dark:border-amber-500/20">
                  <div>{commandOrDetail}</div>
                  {narration && request.reason && (
                    <div className="mt-1.5 pt-1.5 border-t border-amber-200/40 text-text-secondary/80 font-sans dark:border-amber-500/15">
                      {request.reason}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="mt-3 flex items-center flex-wrap gap-2">
            <button
              type="button"
              onClick={() => resolveApproval(request.requestId, 'allow')}
              className="px-3 py-1.5 rounded-lg bg-primary-fill hover:opacity-90 text-white font-medium flex items-center gap-1.5 shadow-sm transition-colors text-label"
            >
              <AppIcon name="check" size={14} />
              <span>允许</span>
            </button>

            {narration?.noAlwaysAllow !== true && (
              <span className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => resolveApproval(request.requestId, 'always', autoPattern)}
                  className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-text-primary border border-slate-200 font-medium flex items-center gap-1 transition-colors text-label dark:bg-white/5 dark:border-white/10 dark:hover:bg-white/10"
                >
                  <AppIcon name="verified_user" size={14} className="text-primary" />
                  <span>总是允许</span>
                </button>
                <span className="text-tiny text-text-secondary/80">以后同类操作不再询问</span>
              </span>
            )}

            <button
              type="button"
              onClick={() => resolveApproval(request.requestId, 'deny')}
              className="px-3 py-1.5 rounded-lg bg-white hover:bg-red-50 text-red-600 border border-red-200 font-medium flex items-center gap-1.5 transition-colors text-label ml-auto dark:bg-white/5 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/15"
            >
              <AppIcon name="close" size={14} />
              <span>拒绝</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
