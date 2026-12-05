import { useEffect } from 'react'
import { useWorkbenchPaneStoreApi } from '../store/workbenchPaneContext'

interface SnapshotUndoOptions {
  isActive: boolean
  /** 当前文档的原生撤销栈是否还有内容；有内容时把 Ctrl+Z 让给编辑器 */
  hasNativeUndo: () => boolean
  /** 当前文档的原生重做栈是否还有内容 */
  hasNativeRedo: () => boolean
  /** 焦点是否落在该编辑器内（避免抢其他输入框的撤销） */
  isOwnTarget: (target: EventTarget | null) => boolean
}

/**
 * Ctrl+Z / Ctrl+Shift+Z 的快照兜底：切换文件后编辑器实例重建、原生撤销栈清空，
 * 此时由标签页级快照接管，把内容回退到切走前的状态。
 * 原生栈仍有内容时完全不介入，保持逐操作撤销的既有体验。
 */
export function useWorkbenchSnapshotUndo({
  isActive,
  hasNativeUndo,
  hasNativeRedo,
  isOwnTarget
}: SnapshotUndoOptions): void {
  const paneStore = useWorkbenchPaneStoreApi()
  useEffect(() => {
    if (!isActive) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      if (!isOwnTarget(event.target)) return

      const direction: 'undo' | 'redo' =
        key === 'y' || event.shiftKey ? 'redo' : 'undo'
      const nativeAvailable = direction === 'undo' ? hasNativeUndo() : hasNativeRedo()
      if (nativeAvailable) return

      const store = paneStore.getState()
      const available =
        direction === 'undo' ? store.canSnapshotUndo() : store.canSnapshotRedo()
      if (!available) return
      event.preventDefault()
      event.stopPropagation()
      store.revertSnapshot(direction)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [hasNativeRedo, hasNativeUndo, isActive, isOwnTarget, paneStore])
}
