/**
 * DiffReviewSourcePill —— 大文档（>2MB 固定源码模式）审阅降级通道的批量操作 pill。
 *
 * 依据统一实施文档 5.2：大文档无预览编辑器实例即无投影、无逐 hunk 操作，
 * 但审阅记录与文件树 badge 正常存在——pill 挂载到源码编辑器分支，提供
 * 文件级批量操作（全部接受/全部拒绝/撤回）与 hunk 计数，消灭 badge 死端。
 * 常规文件的源码模式不挂载本 pill（用户有预览模式可用，盲操作风险不值得承担）。
 *
 * 组件纪律：store-free，纯 props 驱动；store 接线在装配层（WorkbenchEditor）。
 * 视觉复用 .mc-diff-review-pill 语言，与预览分支 pill 同款。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import ConfirmModal from '../../../ConfirmModal'
import type { DiffReviewActions } from '../../../../utils/diffReviewContract'
import { useDiffPillAnchorTop } from './useDiffPillAnchorTop'

const NOTICE_DISMISS_MS = 2600

export interface DiffReviewSourcePillProps {
  filePath: string
  /** 变更计数（body hunks + fm hunk）；null=计数不可得（熔断/在途），此时隐藏计数照常呈现操作入口 */
  totalHunks: number | null
  isNewFile: boolean
  undoDepth: number
  conflicted: boolean
  readOnly: boolean
  actions: DiffReviewActions
}

function opNotice(reason: string | undefined): string {
  switch (reason) {
    case 'stale':
      return '内容已有新编辑，操作失效'
    case 'conflict':
      return '存在外部修改冲突'
    case 'readonly':
      return '只读状态'
    default:
      return '操作失败'
  }
}

export default function DiffReviewSourcePill(props: DiffReviewSourcePillProps): React.JSX.Element | null {
  const { filePath, totalHunks, isNewFile, undoDepth, conflicted, readOnly, actions } = props
  const [confirmRejectAll, setConfirmRejectAll] = useState(false)
  const [confirmRejectNewFile, setConfirmRejectNewFile] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pillAnchor = useDiffPillAnchorTop()

  const showNotice = useCallback((text: string) => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    setNotice(text)
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null
      setNotice(null)
    }, NOTICE_DISMISS_MS)
  }, [])

  useEffect(
    () => () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    },
    []
  )

  const runOp = useCallback(
    async (op: () => Promise<{ ok: boolean; reason?: string }>): Promise<void> => {
      const result = await op()
      if (!result.ok) {
        showNotice(opNotice(result.reason))
      }
    },
    [showNotice]
  )

  const acceptAll = useCallback(() => void runOp(() => actions.acceptAll(filePath)), [actions, filePath, runOp])
  const undo = useCallback(() => void runOp(() => actions.undoLastOperation(filePath)), [actions, filePath, runOp])

  // —— Ctrl+Alt+Z 撤回（与预览分支交互层同款快捷键） ——
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.altKey && event.key.toLowerCase() === 'z') {
        if (undoDepth <= 0) return
        event.preventDefault()
        undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, undoDepth])

  // 计数为 0（diff 已算完且无变更）才隐藏；计数不可得（null：熔断/在途）照常呈现
  // 操作入口——批量手术不依赖 diff 计数，badge 死端消灭优先（统一实施文档 5.2）。
  if (totalHunks !== null && totalHunks <= 0) return null

  const operationsBlocked = conflicted || readOnly
  const fileName = filePath.split(/[\\/]/).pop() ?? filePath

  return (
    <>
      <div
        ref={pillAnchor.pillRef}
        className="mc-diff-review-pill"
        data-diff-review-pill="source"
        style={pillAnchor.top !== null ? { top: pillAnchor.top } : undefined}
      >
        {totalHunks !== null ? <span className="mc-diff-pill-count">{totalHunks} 处变更</span> : null}
        {notice ? <span className="mc-diff-pill-notice">{notice}</span> : null}
        <button
          type="button"
          className="mc-diff-pill-btn mc-diff-pill-accept"
          disabled={operationsBlocked}
          onClick={acceptAll}
        >
          ✓ 全部接受
        </button>
        <button
          type="button"
          className="mc-diff-pill-btn mc-diff-pill-reject"
          disabled={operationsBlocked}
          onClick={() => {
            if (isNewFile) {
              setConfirmRejectNewFile(true)
            } else {
              setConfirmRejectAll(true)
            }
          }}
        >
          ✗ 全部拒绝
        </button>
        <span className="mc-diff-pill-sep" aria-hidden="true" />
        <button
          type="button"
          className="mc-diff-pill-btn mc-diff-pill-undo"
          disabled={undoDepth <= 0}
          onClick={undo}
        >
          ↶
        </button>
      </div>
      {confirmRejectAll && (
        <ConfirmModal
          isOpen
          title="全部拒绝"
          message={`将把「${fileName}」的全部未审阅变更回退到审阅前状态。`}
          confirmText="全部拒绝"
          cancelText="取消"
          type="warning"
          onConfirm={() => {
            setConfirmRejectAll(false)
            void runOp(() => actions.rejectAll(filePath))
          }}
          onCancel={() => setConfirmRejectAll(false)}
        />
      )}
      {confirmRejectNewFile && (
        <ConfirmModal
          isOpen
          title="拒绝新建文件"
          message={`将删除新建文件「${fileName}」。`}
          confirmText="删除文件"
          cancelText="取消"
          type="warning"
          onConfirm={() => {
            setConfirmRejectNewFile(false)
            void runOp(() => actions.rejectAll(filePath))
          }}
          onCancel={() => setConfirmRejectNewFile(false)}
        />
      )}
    </>
  )
}
