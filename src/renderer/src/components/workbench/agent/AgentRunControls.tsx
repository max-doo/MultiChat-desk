import { AppIcon } from '../../icons/AppIcon'
import Modal from '../../ui/Modal'

export interface AgentForkToastState {
  sessionId: string
  parentSessionId?: string
  parentSessionTitle?: string
}

export interface AgentApprovalReturnOrigin {
  targetSessionId: string
  fromSessionId: string | null
  fromTitle: string
  draftText: string
}

export interface AgentRewindAnalysis {
  fileCount: number
  revertible: boolean
  blockedReason: string | null
  alreadyUndone: boolean
}

interface AgentRunControlsProps {
  forkToast: AgentForkToastState | null
  currentSessionId: string | null
  approvalReturnOrigin: AgentApprovalReturnOrigin | null
  clearForkToastTimer: () => void
  scheduleForkToastDismiss: () => void
  dismissForkToast: () => void
  handleSelectSession: (sessionId: string) => void
  handleReturnFromApproval: () => Promise<void>
  setApprovalReturnOrigin: (value: null) => void
  rewindConfirmOpen: boolean
  setRewindConfirmOpen: (open: boolean) => void
  rewindAnalysis: AgentRewindAnalysis | null
  rewindError: string | null
  rewindBusy: boolean
  handleRewindConfirm: (revertFiles: boolean) => Promise<void>
}

/** 运行控制的非流内反馈层：分支提示、审批返回胶囊与撤回确认。 */
export function AgentRunControls({
  forkToast,
  currentSessionId,
  approvalReturnOrigin,
  clearForkToastTimer,
  scheduleForkToastDismiss,
  dismissForkToast,
  handleSelectSession,
  handleReturnFromApproval,
  setApprovalReturnOrigin,
  rewindConfirmOpen,
  setRewindConfirmOpen,
  rewindAnalysis,
  rewindError,
  rewindBusy,
  handleRewindConfirm
}: AgentRunControlsProps): JSX.Element {
  return (
    <>
          {forkToast && forkToast.sessionId === currentSessionId && (
            <div
              onMouseEnter={clearForkToastTimer}
              onMouseLeave={scheduleForkToastDismiss}
              className="pointer-events-auto absolute top-3 left-1/2 -translate-x-1/2 z-popover max-w-[92%] liquid-glass-menu rounded-full pl-3 pr-2 py-1.5 flex items-center gap-2 text-caption text-text-primary dark:text-gray-100 shadow-float"
            >
              <span className="w-4 h-4 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <AppIcon name="check" size={12} />
              </span>
              <span className="truncate">已创建并切换至新分支</span>
              {forkToast.parentSessionId && (
                <button
                  type="button"
                  onClick={() => {
                    dismissForkToast()
                    handleSelectSession(forkToast.parentSessionId!)
                  }}
                  className="px-2 py-0.5 rounded-full bg-primary-fill/10 hover:bg-primary-fill/20 text-primary dark:text-blue-300 font-medium transition-colors shrink-0"
                >
                  回原对话
                </button>
              )}
              <button
                type="button"
                onClick={dismissForkToast}
                className="p-0.5 rounded-full text-text-secondary hover:text-text-primary dark:hover:text-gray-200 transition-colors shrink-0"
                aria-label="关闭提示"
              >
                <AppIcon name="close" size={12} />
              </button>
            </div>
          )}

          {/* 从后台待确认横幅/队列跳转过来时，居中悬浮液态玻璃胶囊提供一键返回（同源 forkToast，不占正文流高度） */}
          {approvalReturnOrigin &&
            currentSessionId === approvalReturnOrigin.targetSessionId &&
            !(forkToast && forkToast.sessionId === currentSessionId) && (
              <div className="pointer-events-auto absolute top-3 left-1/2 -translate-x-1/2 z-popover max-w-[92%] liquid-glass-menu rounded-full pl-2.5 pr-1.5 py-1 flex items-center gap-1 text-caption text-text-primary dark:text-gray-100 shadow-float">
                <button
                  type="button"
                  onClick={() => void handleReturnFromApproval()}
                  className="inline-flex items-center gap-1.5 min-w-0 hover:text-primary dark:hover:text-blue-300 transition-colors"
                  title={`返回「${approvalReturnOrigin.fromTitle}」`}
                >
                  <span className="w-4 h-4 rounded-full bg-primary-fill/10 text-primary dark:bg-primary-fill/20 dark:text-blue-300 flex items-center justify-center shrink-0">
                    <AppIcon name="arrow_back" size={12} />
                  </span>
                  <span className="font-medium truncate max-w-[200px]">
                    返回「{approvalReturnOrigin.fromTitle}」
                  </span>
                </button>
                <span className="w-px h-3 mx-0.5 bg-gray-300/70 dark:bg-white/15 shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => setApprovalReturnOrigin(null)}
                  className="p-0.5 rounded-full text-text-secondary hover:text-text-primary dark:hover:text-gray-200 transition-colors shrink-0"
                  aria-label="关闭返回提示"
                >
                  <AppIcon name="close" size={12} />
                </button>
              </div>
            )}

        <Modal open={rewindConfirmOpen} onClose={() => setRewindConfirmOpen(false)} size="sm" variant="glass">
          <div className="p-5">
            <div className="mb-4 flex items-center gap-3">
              <AppIcon name="undo" size={20} className="text-primary" />
              <h3 className="text-title font-semibold text-text-primary">撤回这条提问</h3>
            </div>

            <div className="mb-5 text-body leading-relaxed text-text-secondary">
              {rewindAnalysis && rewindAnalysis.fileCount > 0 ? (
                rewindAnalysis.alreadyUndone ? (
                  <p>本轮修改的文件已回滚到修改前状态。撤回后回到这条提问之前，原提问会重新填入输入框。</p>
                ) : (
                  <>
                    <p>这一轮 Agent 修改了 {rewindAnalysis.fileCount} 个文件。撤回后回到这条提问之前，原提问会重新填入输入框。</p>
                    {rewindAnalysis.revertible ? (
                      <p className="mt-2">可以同时把这些文件回滚到修改前的状态，或只撤回对话、保留文件现状。</p>
                    ) : (
                      <p className="mt-2">
                        {rewindAnalysis.blockedReason}，无法安全回滚文件；只能选择保留文件、仅撤回对话。
                      </p>
                    )}
                  </>
                )
              ) : (
                <p>将回到这条提问之前的状态，原提问会重新填入输入框供修改后重新发送。本轮没有文件修改。</p>
              )}
              {rewindError && (
                <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-caption text-rose-600 dark:bg-rose-500/10 dark:text-rose-400">
                  {rewindError}
                </p>
              )}
            </div>

            <div className="flex flex-col-reverse gap-2">
              <button
                type="button"
                onClick={() => setRewindConfirmOpen(false)}
                disabled={rewindBusy}
                className="h-9 rounded-lg border border-black/10 bg-black/[0.04] px-4 text-body font-medium text-text-secondary transition-colors hover:bg-black/[0.08] hover:text-text-primary disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.06] dark:hover:bg-white/[0.12]"
              >
                取消
              </button>
              {rewindAnalysis && rewindAnalysis.fileCount > 0 && rewindAnalysis.revertible && !rewindAnalysis.alreadyUndone && (
                <button
                  type="button"
                  onClick={() => void handleRewindConfirm(false)}
                  disabled={rewindBusy}
                  className="h-9 rounded-lg border border-black/10 px-4 text-body font-medium text-text-primary transition-colors hover:bg-black/[0.06] disabled:opacity-50 dark:border-white/15 dark:hover:bg-white/10"
                >
                  保留文件，仅撤回对话
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  void handleRewindConfirm(
                    Boolean(rewindAnalysis && rewindAnalysis.fileCount > 0 && rewindAnalysis.revertible && !rewindAnalysis.alreadyUndone)
                  )
                }
                disabled={rewindBusy}
                className="h-9 rounded-lg bg-primary-fill px-4 text-body font-medium text-white transition-colors hover:bg-primary-fill/80 disabled:opacity-50"
              >
                {rewindBusy
                  ? '正在撤回…'
                  : rewindAnalysis && rewindAnalysis.fileCount > 0 && rewindAnalysis.revertible && !rewindAnalysis.alreadyUndone
                    ? '撤回文件修改和对话'
                    : '撤回对话'}
              </button>
            </div>
          </div>
        </Modal>
    </>
  )
}
