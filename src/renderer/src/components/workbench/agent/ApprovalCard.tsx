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
    <div className="my-2 p-3 rounded-xl border border-warning/30 bg-warning-tint/10 text-fg-primary shadow-sm text-label select-none">
      <div className="flex items-start gap-2.5">
        <div className="p-1 rounded-md bg-warning-tint/10 text-warning shrink-0 mt-0.5">
          <AppIcon name="shield_alert" size={16} />
        </div>
        <div className="min-w-0 flex-1">
          {/* Worker 归因头（方案 7.4）：审批来自子会话时显著标注，主会话审批无此行 */}
          {request.workerMeta && (
            <div className="mb-1 flex items-center gap-1.5 text-caption text-fg-muted">
              <WorkerTypeBadge type={request.workerMeta.type} />
              <span className="min-w-0 truncate">来自 {request.workerMeta.description}</span>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-fg-primary">
              需要你的确认
              {narration && (
                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-warning-tint/15 text-warning font-normal text-tiny">
                  {narration.categoryLabel}
                </span>
              )}
            </span>
          </div>

          {narration ? (
            <>
              <div className="mt-1.5 text-body text-fg-primary leading-relaxed">
                {narration.headline}
              </div>
              <div className="text-caption text-fg-muted mt-1 leading-relaxed">
                {narration.consequence}
              </div>
              {narration.facts.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {narration.facts.map((fact) => (
                    <span
                      key={fact}
                      className="px-1.5 py-0.5 rounded bg-surface-solid border border-warning/25 text-caption text-fg-muted"
                    >
                      {fact}
                    </span>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="text-caption text-fg-muted mt-1 leading-relaxed">
              {request.reason || '受限模式下需要确认方可执行该操作'}
            </div>
          )}

          {/* 审批模型的影响分析：仅在模型裁决"不确定转人工"时存在。
              解释者是 reasoning-blind 的审批模型而非执行 agent——不受 agent
              自我辩护影响，但仍是模型输出，必须明确标注来源与不确定性。 */}
          {request.modelExplanation && (
            <div className="mt-2 rounded-lg border border-info/30 bg-info/10 px-2.5 py-2">
              <div className="flex items-center gap-1 text-caption font-medium text-info">
                <AppIcon name="auto_awesome" size={12} className="shrink-0" />
                <span>审批模型分析</span>
              </div>
              <div className="mt-1 text-caption text-fg-primary leading-relaxed select-text">
                {request.modelExplanation}
              </div>
            </div>
          )}

          {commandOrDetail && (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setShowDetail(!showDetail)}
                className="flex items-center gap-0.5 text-caption text-fg-muted hover:text-fg-primary transition-colors"
              >
                <AppIcon
                  name="expand_more"
                  size={12}
                  className={`transition-transform ${showDetail ? 'rotate-180' : ''}`}
                />
                <span>查看命令内容</span>
              </button>
              {showDetail && (
                <div className="mt-1 p-2 rounded bg-surface-panel border border-warning/25 font-mono text-caption text-fg-primary break-all select-text">
                  <div>{commandOrDetail}</div>
                  {narration && request.reason && (
                    <div className="mt-1.5 pt-1.5 border-t border-warning/20 text-fg-muted/80 font-sans">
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
              className="px-3 py-1.5 rounded-lg bg-primary-fill hover:opacity-90 text-on-fill font-medium flex items-center gap-1.5 shadow-sm transition-colors text-label"
            >
              <AppIcon name="check" size={14} />
              <span>允许</span>
            </button>

            {narration?.noAlwaysAllow !== true && (
              <span className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => resolveApproval(request.requestId, 'always', autoPattern)}
                  className="px-2.5 py-1.5 rounded-lg bg-surface-solid hover:bg-surface-hover text-fg-primary border border-border-subtle font-medium flex items-center gap-1 transition-colors text-label"
                >
                  <AppIcon name="verified_user" size={14} className="text-primary" />
                  <span>总是允许</span>
                </button>
                <span className="text-tiny text-fg-muted/80">以后同类操作不再询问</span>
              </span>
            )}

            <button
              type="button"
              onClick={() => resolveApproval(request.requestId, 'deny')}
              className="px-3 py-1.5 rounded-lg bg-surface-solid hover:bg-danger/10 text-danger border border-danger/30 font-medium flex items-center gap-1.5 transition-colors text-label ml-auto"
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
