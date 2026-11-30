import WorkbenchFooterPopover, { WorkbenchFooterPopoverHeader } from './WorkbenchFooterPopover'
import WorkspaceMenuContent from './WorkspaceMenuContent'

interface WorkbenchVaultPopoverProps {
  anchorRef: { current: HTMLElement | null }
  onClose: () => void
  onSwitch?: (path: string, name: string) => void | Promise<void>
}

/**
 * 知识库管理与切换一体化浮层：
 * 融合原先割裂的“切换工作区”与“管理仓库”二级弹窗。
 * 在单层面板中支持 1 击即时切换、路径查看、在资源管理器中打开、复制路径、以及从列表移除。
 */
export default function WorkbenchVaultPopover({
  anchorRef,
  onClose,
  onSwitch
}: WorkbenchVaultPopoverProps): JSX.Element {
  return (
    <WorkbenchFooterPopover
      anchorRef={anchorRef}
      ariaLabel="切换工作区"
      onRequestClose={onClose}
    >
      <WorkbenchFooterPopoverHeader title="切换工作区" onClose={onClose} />
      <WorkspaceMenuContent onClose={onClose} onSwitch={onSwitch} />
    </WorkbenchFooterPopover>
  )
}
