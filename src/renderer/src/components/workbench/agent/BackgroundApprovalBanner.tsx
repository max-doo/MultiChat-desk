import { memo, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import type { AgentApprovalRequest } from '../../../types/agent'

export interface BackgroundApprovalGroup {
  sessionId: string
  sessionTitle: string
  cwd?: string
  folderName?: string
  requests: AgentApprovalRequest[]
  earliestAt?: number
}

export interface BackgroundApprovalBannerProps {
  groups: BackgroundApprovalGroup[]
  onGoToSession: (sessionId: string) => void
}

function summarizeApproval(req: AgentApprovalRequest | undefined): string {
  if (!req) return '有操作需要确认'
  return req.narration?.headline || req.reason || '有操作需要确认'
}

/**
 * 后台对话待确认的非侵入式提示条（挂载于 Composer 上方流内）。
 * 绝不把后台会话的审批弹窗直接塞入当前对话流，也不抢占输入框焦点；
 * 用户可点击「前往处理」跳入原会话核对上下文并批复。
 */
export const BackgroundApprovalBanner = memo(function BackgroundApprovalBanner({
  groups,
  onGoToSession
}: BackgroundApprovalBannerProps): JSX.Element | null {
  const [expanded, setExpanded] = useState(false)

  if (groups.length === 0) return null

  if (groups.length === 1) {
    const group = groups[0]
    const count = group.requests.length
    const summary = summarizeApproval(group.requests[0])

    return (
      <div className="px-5 pb-1.5 select-none">
        <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface-solid shadow-sm text-label">
          <div className="flex items-center gap-2.5 px-3 py-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-warning-tint/10 text-accent-amber-emphasis">
              <AppIcon name="shield_alert" size={14} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-label font-medium text-fg-primary truncate">
                  {count > 1
                    ? `后台对话「${group.sessionTitle}」有 ${count} 项待确认`
                    : `后台对话「${group.sessionTitle}」待确认`}
                </span>
                {group.folderName && (
                  <span className="shrink-0 inline-flex items-center gap-0.5 text-caption text-fg-muted">
                    <AppIcon name="folder" size={12} />
                    <span className="truncate max-w-[96px]">{group.folderName}</span>
                  </span>
                )}
              </div>
              <div className="text-caption text-fg-muted truncate" title={summary}>
                {summary}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onGoToSession(group.sessionId)}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-warning/30 bg-warning-tint/10 hover:bg-warning-tint/15 text-warning text-caption font-medium transition-colors"
            >
              <span>去处理</span>
              <AppIcon name="arrow_forward" size={12} />
            </button>
          </div>
        </div>
      </div>
    )
  }

  const totalRequests = groups.reduce((acc, g) => acc + g.requests.length, 0)

  return (
    <div className="px-5 pb-1.5 select-none">
      <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface-solid shadow-sm text-label">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="w-full flex items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-surface-subtle focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
        >
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-warning-tint/10 text-accent-amber-emphasis">
            <AppIcon name="shield_alert" size={14} />
          </span>
          <span className="shrink-0 text-label font-medium text-fg-primary">
            {groups.length} 个后台对话待确认
          </span>
          <span className="min-w-0 flex-1 truncate text-caption text-fg-muted">
            共 {totalRequests} 项操作 · 点击展开
          </span>
          <AppIcon
            name="expand_more"
            size={16}
            className={`shrink-0 text-fg-muted transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        </button>

        {expanded && (
          <div className="border-t border-border-subtle divide-y divide-border-subtle">
            {groups.map((group) => {
              const count = group.requests.length
              const summary = summarizeApproval(group.requests[0])
              return (
                <div
                  key={group.sessionId}
                  className="flex items-center gap-2.5 px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-label font-medium text-fg-primary truncate">
                        {group.sessionTitle}
                      </span>
                      {count > 1 && (
                        <span className="shrink-0 px-1.5 py-0.5 rounded-full border border-warning/30 bg-warning-tint/10 text-warning text-tiny font-semibold">
                          {count} 项
                        </span>
                      )}
                      {group.folderName && (
                        <span className="shrink-0 inline-flex items-center gap-0.5 text-caption text-fg-muted">
                          <AppIcon name="folder" size={12} />
                          <span className="truncate max-w-[90px]">{group.folderName}</span>
                        </span>
                      )}
                    </div>
                    <div className="text-caption text-fg-muted truncate" title={summary}>
                      {summary}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onGoToSession(group.sessionId)}
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-warning/30 bg-warning-tint/10 hover:bg-warning-tint/15 text-warning text-caption font-medium transition-colors"
                  >
                    <span>去处理</span>
                    <AppIcon name="arrow_forward" size={12} />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
})
