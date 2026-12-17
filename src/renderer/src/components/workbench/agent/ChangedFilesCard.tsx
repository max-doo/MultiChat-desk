import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import ConfirmModal from '../../ConfirmModal'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import { agentChipOpenOptions, resolveAbsolute, toWorkspaceRelative } from './filePathUtils'
import type {
  AgentFileChange,
  AgentFileSnapshot,
  AgentTurnFileChanges
} from '../../../../../shared/types/agentRuntime'

interface ChangedFilesCardProps {
  sessionId: string
  cwd: string
  record: AgentTurnFileChanges
  /** When true, render the undo/redo controls. */
  interactive?: boolean
  /**
   * undo/redo 后的记录刷新通道。缺省走实例 store 的 fetchFileChanges（写回父会话
   * fileChangesRecord 切片，供主会话卡消费）。worker 抽屉场景必须注入直读通道——
   * 该卡片 sessionId 是 worker 会话 id，缺省路径会把 worker 变更记录写进父会话切片，
   * 导致主会话卡错误展示 worker 的改动。
   */
  onRefreshRecord?: () => Promise<void> | void
}

interface FileRowState {
  change: AgentFileChange
  baseline?: AgentFileSnapshot
  target?: AgentFileSnapshot
  /** True when the live file no longer matches the snapshot recorded for it. */
  stale: boolean
  /** Per-file revert state — falls back to record-level status for legacy records. */
  status: 'applied' | 'undone'
}

/**
 * Turn-scoped summary of files the agent touched, plus undo/redo when safe.
 * Rendered by the runtime — the model is not involved in producing this card.
 */
export function ChangedFilesCard({
  sessionId,
  cwd,
  record,
  interactive = true,
  onRefreshRecord
}: ChangedFilesCardProps): JSX.Element | null {
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const openFile = useWorkbenchStore((s) => s.openFile)
  const fetchFileChanges = useAgentSessionStore((s) => s.fetchFileChanges)
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busyPath, setBusyPath] = useState<string | null>(null)
  // Synchronous re-entrancy guard: `busyPath` state reads through the render
  // closure and can lag one frame behind rapid double clicks, letting two
  // row operations slip through before the first re-render commits. The ref
  // is written in the same tick as the click. The '*' sentinel marks a batch
  // (footer) operation so rows and the other batch button stay disabled.
  const busyRef = useRef<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [staleMap, setStaleMap] = useState<Record<string, boolean>>({})
  const checkSeqRef = useRef(0)

  const beginOp = useCallback((key: string): boolean => {
    if (busyRef.current !== null) return false
    busyRef.current = key
    setBusyPath(key)
    return true
  }, [])

  const endOp = useCallback((): void => {
    busyRef.current = null
    setBusyPath(null)
  }, [])

  const fileStatus = useCallback(
    (path: string): 'applied' | 'undone' => record.fileStatus?.[path] ?? record.status,
    [record]
  )

  const checkStale = useCallback(
    async (): Promise<void> => {
      if (record.files.length === 0) {
        setStaleMap({})
        return
      }
      const seq = ++checkSeqRef.current
      setLoading(true)
      try {
        const paths = record.files.map((f) => f.path)
        // Each file is validated against the snapshot its own state depends
        // on: target for applied files, baseline for undone ones. The two
        // checks run together and merge per row.
        const [targetRes, baselineRes] = await Promise.all([
          window.api.agentCheckFilesStale(sessionId, paths, 'target').catch(() => null),
          window.api.agentCheckFilesStale(sessionId, paths, 'baseline').catch(() => null)
        ])
        if (checkSeqRef.current !== seq) return
        const merged: Record<string, boolean> = {}
        for (const p of paths) {
          merged[p] =
            fileStatus(p) === 'undone'
              ? baselineRes?.data?.[p] === true
              : targetRes?.data?.[p] === true
        }
        setStaleMap(merged)
      } finally {
        if (checkSeqRef.current === seq) {
          setLoading(false)
        }
      }
    },
    [sessionId, record.files, fileStatus]
  )

  useEffect(() => {
    // Revalidate whenever the record instance changes (mount, refetch after
    // an undo/redo). Staleness now depends on per-file status, so the merged
    // check is always the correct one.
    void checkStale()
  }, [checkStale])

  const rows = useMemo<FileRowState[]>(() => {
    return record.files.map((f) => ({
      change: f,
      baseline: record.baseline[f.path],
      target: record.target[f.path],
      stale: staleMap[f.path] === true,
      status: record.fileStatus?.[f.path] ?? record.status
    }))
  }, [record, staleMap])

  const appliedRows = useMemo(() => rows.filter((r) => r.status !== 'undone'), [rows])
  const undoneRows = useMemo(() => rows.filter((r) => r.status === 'undone'), [rows])
  const staleCount = useMemo(() => rows.filter((r) => r.stale).length, [rows])
  const staleAppliedCount = useMemo(
    () => appliedRows.filter((r) => r.stale).length,
    [appliedRows]
  )
  const staleUndoneCount = useMemo(
    () => undoneRows.filter((r) => r.stale).length,
    [undoneRows]
  )
  /** Files whose revert would need a baseline write they don't have. */
  const unrevertibleCount = useMemo(
    () => appliedRows.filter((r) => r.change.noBaselineBlob === true && !r.change.isNew).length,
    [appliedRows]
  )
  const canUndo =
    interactive &&
    appliedRows.length > 0 &&
    staleAppliedCount === 0 &&
    unrevertibleCount === 0
  const canRedo = interactive && undoneRows.length > 0 && staleUndoneCount === 0

  const refreshAfterOp = useCallback(async (): Promise<void> => {
    if (onRefreshRecord) {
      await onRefreshRecord()
    } else {
      await fetchFileChanges(sessionId)
    }
    void checkStale()
  }, [onRefreshRecord, fetchFileChanges, sessionId, checkStale])

  const handleUndo = async (): Promise<void> => {
    setConfirming(false)
    if (!beginOp('*')) return
    setError(null)
    try {
      const res = await window.api.agentRevertFileChanges(sessionId)
      if (!res.success) {
        setError(res.error || '撤销失败')
        return
      }
      await refreshAfterOp()
    } finally {
      endOp()
    }
  }

  const handleRedo = async (): Promise<void> => {
    if (!beginOp('*')) return
    setError(null)
    try {
      const res = await window.api.agentReapplyFileChanges(sessionId)
      if (!res.success) {
        setError(res.error || '恢复失败')
        return
      }
      await refreshAfterOp()
    } finally {
      endOp()
    }
  }

  const handleRevertOne = useCallback(
    async (path: string): Promise<void> => {
      if (!beginOp(path)) return
      setError(null)
      try {
        const res = await window.api.agentRevertFileChanges(sessionId, [path])
        if (!res.success) {
          setError(res.error || '撤销失败')
          return
        }
        await refreshAfterOp()
      } finally {
        endOp()
      }
    },
    [beginOp, endOp, sessionId, refreshAfterOp]
  )

  const handleReapplyOne = useCallback(
    async (path: string): Promise<void> => {
      if (!beginOp(path)) return
      setError(null)
      try {
        const res = await window.api.agentReapplyFileChanges(sessionId, [path])
        if (!res.success) {
          setError(res.error || '恢复失败')
          return
        }
        await refreshAfterOp()
      } finally {
        endOp()
      }
    },
    [beginOp, endOp, sessionId, refreshAfterOp]
  )

  const handleToggleOpen = (): void => {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    void checkStale()
  }

  const handleOpenInEditor = useCallback(
    async (filePath: string, e: { ctrlKey: boolean; metaKey: boolean; button: number }): Promise<void> => {
      const abs = resolveAbsolute(cwd, filePath)
      const rel = workspacePath
        ? toWorkspaceRelative(workspacePath, cwd, filePath)
        : null
      if (rel) {
        const opened = await openFile(rel, agentChipOpenOptions(e))
        if (opened) return
      }
      // Outside the workspace (or open failed) → fall back to revealing the
      // file in its containing folder so the user can still locate it.
      void window.api.agentRevealFile(abs)
    },
    [cwd, workspacePath, openFile]
  )

  if (record.files.length === 0) {
    return null
  }

  const total = record.files.length
  const allUndone = undoneRows.length === total
  const someUndone = undoneRows.length > 0

  return (
    <>
      <div className="mt-1 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:border-white/10 dark:bg-white/[0.03]">
        <button
          type="button"
          onClick={handleToggleOpen}
          aria-expanded={open}
          className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-gray-50 dark:hover:bg-white/5"
        >
          <span
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${
              staleCount > 0 && !allUndone
                ? 'bg-amber-50 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400'
                : 'bg-gray-100 text-gray-500 dark:bg-white/10 dark:text-gray-400'
            }`}
          >
            {loading ? (
              <AppIcon name="progress_activity" size={16} className="animate-spin" />
            ) : allUndone ? (
              <AppIcon name="undo" size={16} />
            ) : staleCount > 0 ? (
              <AppIcon name="file_warning" size={16} />
            ) : (
              <AppIcon name="file_check" size={16} />
            )}
          </span>
          <span className="min-w-0 flex-1 text-caption text-text-primary">
            <span className="font-medium">
              {allUndone ? '已撤销' : '已修改'} {total} 个文件
            </span>
            {someUndone && !allUndone && (
              <span className="ml-1.5 text-caption text-text-secondary">
                其中 {undoneRows.length} 个已撤销
              </span>
            )}
            {staleCount > 0 && !allUndone && (
              <span className="ml-1.5 text-caption text-amber-600 dark:text-amber-400">
                {staleCount} 个已被外部修改
              </span>
            )}
          </span>
          <AppIcon
            name="expand_more"
            size={14}
            className={`shrink-0 text-text-secondary transition-transform ${
              open ? 'rotate-180' : ''
            }`}
          />
        </button>

        {open && rows && (
          <>
            <div className="border-t border-gray-100 dark:border-white/5">
              {rows.map(({ change, stale, status }) => {
                const abs = resolveAbsolute(cwd, change.path)
                const dirPart = change.path.replace(/[/\\][^/\\]+$/, '')
                const hasDir = dirPart !== change.path
                const rowUndone = status === 'undone'
                const rowBusy = busyPath === change.path
                const rowRevertBlocked =
                  !interactive || stale || rowBusy || (change.noBaselineBlob === true && !change.isNew)
                return (
                  <div
                    key={change.path}
                    className="flex items-center gap-2 border-b border-gray-100 px-3 py-1.5 last:border-b-0 dark:border-white/5"
                  >
                    <div className="min-w-0 flex-1">
                      {change.isDeleted ? (
                        <div
                          title={abs}
                          className="truncate font-mono text-label text-text-secondary line-through"
                        >
                          {change.name}
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => void handleOpenInEditor(change.path, e)}
                          onAuxClick={(e) => {
                            if (e.button !== 1) return
                            e.preventDefault()
                            void handleOpenInEditor(change.path, e)
                          }}
                          title={abs}
                          className="block max-w-full truncate text-left font-mono text-label text-text-primary transition-colors hover:text-primary"
                        >
                          {change.name}
                        </button>
                      )}
                      {hasDir && (
                        <div className="truncate text-caption text-text-secondary">
                          {dirPart}
                        </div>
                      )}
                    </div>
                    {change.isNew ? (
                      <span className="shrink-0 rounded-full bg-emerald-50 px-1.5 py-0.5 text-tiny font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                        新建
                      </span>
                    ) : change.isDeleted ? (
                      <span className="shrink-0 rounded-full bg-rose-50 px-1.5 py-0.5 text-tiny font-semibold text-rose-600 dark:bg-rose-500/15 dark:text-rose-300">
                        已删除
                      </span>
                    ) : stale ? (
                      <span className="shrink-0 rounded-full bg-gray-100 px-1.5 py-0.5 text-tiny font-semibold text-text-secondary dark:bg-white/10">
                        已变化
                      </span>
                    ) : null}
                    {rowUndone && (
                      <span className="shrink-0 rounded-full bg-gray-100 px-1.5 py-0.5 text-tiny font-semibold text-text-secondary dark:bg-white/10">
                        已撤销
                      </span>
                    )}
                    {!change.isNew && !change.isDeleted && (
                      <span className="shrink-0 font-mono text-caption text-text-secondary">
                        {change.added > 0 && (
                          <span className="text-emerald-600 dark:text-emerald-400">+{change.added}</span>
                        )}{' '}
                        {change.deleted > 0 && (
                          <span className="text-rose-500 dark:text-rose-400">-{change.deleted}</span>
                        )}
                      </span>
                    )}
                    {!rowUndone && (
                      <button
                        type="button"
                        onClick={() => void handleRevertOne(change.path)}
                        disabled={rowRevertBlocked || (busyPath !== null && !rowBusy)}
                        title={
                          !interactive
                            ? '任务正在运行，无法安全撤销'
                            : change.noBaselineBlob === true && !change.isNew
                            ? '缺少修改前基线快照（命令修改或超大文件），无法安全撤销'
                            : stale
                              ? '文件已被外部修改，无法安全撤销'
                              : '仅撤销此文件的修改'
                        }
                              className="shrink-0 rounded p-1 text-text-secondary transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-text-secondary dark:hover:bg-rose-500/10 dark:hover:text-rose-300"
                      >
                        {rowBusy ? (
                          <AppIcon name="progress_activity" size={12} className="animate-spin" />
                        ) : (
                          <AppIcon name="undo" size={12} />
                        )}
                      </button>
                    )}
                    {rowUndone && (
                      <button
                        type="button"
                        onClick={() => void handleReapplyOne(change.path)}
                        disabled={!interactive || stale || rowBusy || (busyPath !== null && !rowBusy)}
                        title={
                          !interactive
                            ? '任务正在运行，无法安全恢复'
                            : stale
                              ? '文件在撤销后被外部修改，无法安全恢复'
                              : '重新应用此文件的修改'
                        }
                        className="shrink-0 rounded p-1 text-text-secondary transition-colors hover:bg-gray-100 hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent dark:hover:bg-white/10"
                      >
                        {rowBusy ? (
                          <AppIcon name="progress_activity" size={12} className="animate-spin" />
                        ) : (
                          <AppIcon name="redo" size={12} />
                        )}
                      </button>
                    )}
                    {!change.isDeleted && (
                      <button
                        type="button"
                        onClick={() => void window.api.agentRevealFile(abs)}
                        title="打开所在文件夹"
                        className="shrink-0 rounded p-1 text-text-secondary transition-colors hover:bg-gray-100 hover:text-text-primary dark:hover:bg-white/10"
                      >
                        <AppIcon name="folder_open" size={12} />
                      </button>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-gray-100 bg-gray-50/60 px-3 py-1.5 dark:border-white/5 dark:bg-white/[0.02]">
              {error && (
                <span className="mr-auto text-caption text-rose-500 dark:text-rose-400">{error}</span>
              )}
              {appliedRows.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConfirming(true)}
                  disabled={!canUndo || busyPath !== null}
                  title={
                    canUndo
                      ? '将全部未撤销的文件回滚到本次任务开始前的状态'
                      : unrevertibleCount > 0
                        ? '部分文件缺少基线快照（命令修改或超大文件），无法安全撤销'
                        : staleAppliedCount > 0
                          ? '部分文件已被外部修改，无法安全撤销'
                          : undefined
                  }
                  className="rounded-md border border-gray-200 bg-white px-2.5 py-0.5 text-caption text-rose-600 transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-white dark:border-white/10 dark:bg-transparent dark:text-rose-400 dark:hover:bg-rose-500/10"
                >
                  撤销全部修改
                </button>
              )}
              {undoneRows.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handleRedo()}
                  disabled={!canRedo || busyPath !== null}
                  title={
                    canRedo
                      ? '重新应用全部已撤销的修改'
                      : staleUndoneCount > 0
                        ? '文件已被外部修改，无法安全恢复'
                        : undefined
                  }
                  className="rounded-md border border-gray-200 bg-white px-2.5 py-0.5 text-caption text-text-secondary transition-colors hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/10 dark:bg-transparent dark:hover:bg-white/10"
                >
                  恢复全部修改
                </button>
              )}
            </div>
          </>
        )}
      </div>

      <ConfirmModal
        isOpen={confirming}
        title={`撤销 ${appliedRows.length} 处文件修改？`}
        message="将回滚到本次任务开始前的状态，此操作会覆盖当前文件内容。"
        confirmText="确认撤销"
        cancelText="取消"
        type="danger"
        onConfirm={handleUndo}
        onCancel={() => setConfirming(false)}
      />
    </>
  )
}

export default ChangedFilesCard
