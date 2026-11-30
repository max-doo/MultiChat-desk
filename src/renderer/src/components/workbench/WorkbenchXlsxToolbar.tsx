/**
 * .xlsx 编辑工具栏：对齐 markdown/docx 编辑面的"顶部工具栏"形态。
 *
 * 内容取舍（最小充分，右键菜单/快捷键仍是全量入口）：
 * - 保存、复制、粘贴、清除内容、合并（合并/取消合并随选区语义切换）为直接按钮；
 * - 行列插入/删除/行高/列宽收进三个文字下拉（对齐 markdown 工具栏的紧凑表达）；
 * - 无撤销/重做（v2 范围明确不做），无格式刷/数字格式（未实现的能力不进界面）。
 *
 * 行为语义：
 * - 预览模式下仅复制可用，其余编辑类控件整体置灰（编辑入口在右上角 switcher）；
 * - 行列操作目标为当前选区的行/列跨度（与网格右键横扫语义一致）；
 * - 操作本体全部由 WorkbenchDataTable 的 imperative handle 转发，与本组件零逻辑分叉。
 */
import { useCallback } from 'react'
import type { RefObject } from 'react'
import { AppIcon } from '../icons/AppIcon'
import WorkbenchDropDown, { WorkbenchDropDownItem, WorkbenchDropDownDivider } from './WorkbenchDropDown'
import type { GridSelectionInfo, GridStructurePerms, WorkbenchDataTableHandle } from './WorkbenchDataTable'
import { useWorkbenchPaneStoreApi } from '../../store/workbenchPaneContext'

interface WorkbenchXlsxToolbarProps {
  /** 编辑模式（viewMode=edit 且文件可编辑） */
  editingEnabled: boolean
  selection: GridSelectionInfo | null
  perms: GridStructurePerms | null
  dirty: boolean
  saving: boolean
  gridRef: RefObject<WorkbenchDataTableHandle | null>
}

export default function WorkbenchXlsxToolbar(props: WorkbenchXlsxToolbarProps): JSX.Element {
  const { editingEnabled, selection, perms, dirty, saving, gridRef } = props
  const wbStoreApi = useWorkbenchPaneStoreApi()

  const hasSelection = selection?.hasSelection === true
  const editReady = editingEnabled && hasSelection

  const handleSave = useCallback(() => {
    void wbStoreApi.getState().saveActiveFile()
  }, [wbStoreApi])

  const grid = (): WorkbenchDataTableHandle | null => gridRef.current

  const iconBtnClass =
    'w-8 h-8 flex items-center justify-center rounded-md text-text-primary transition-colors hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed'
  const dropBtnClass =
    'h-8 px-2 flex items-center gap-0.5 rounded-md text-text-primary transition-colors text-body hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed'
  const itemClass =
    'w-full text-left px-3 py-1.5 flex items-center gap-2 transition-colors text-text-primary hover:bg-black/5 dark:hover:bg-white/5 disabled:opacity-40 disabled:hover:bg-transparent disabled:cursor-not-allowed'
  const dividerClass = 'w-[1px] h-4 bg-black/10 dark:bg-white/10 mx-1 shrink-0'

  const mergeActive = selection?.canUnmerge === true

  return (
    <div className="h-12 px-3 flex items-center gap-0.5 shrink-0 overflow-x-auto no-scrollbar backdrop-blur-md border-b bg-white/70 dark:bg-gray-800/70 border-black/5 dark:border-white/5 select-none">
      <button
        type="button"
        onClick={handleSave}
        disabled={!dirty || saving}
        className={iconBtnClass}
        title="保存 (Ctrl+S)"
        aria-label="保存"
      >
        <AppIcon name="save" size={20} />
      </button>

      <div className={dividerClass} />

      <button
        type="button"
        onClick={() => grid()?.copySelection()}
        disabled={!hasSelection}
        className={iconBtnClass}
        title="复制 (Ctrl+C)"
        aria-label="复制"
      >
        <AppIcon name="content_copy" size={20} />
      </button>
      <button
        type="button"
        onClick={() => grid()?.pasteClipboard()}
        disabled={!editReady}
        className={iconBtnClass}
        title="粘贴 (Ctrl+V)"
        aria-label="粘贴"
      >
        <AppIcon name="content_paste" size={20} />
      </button>
      <button
        type="button"
        onClick={() => grid()?.clearSelection()}
        disabled={!editReady}
        className={iconBtnClass}
        title="清除内容 (Delete)"
        aria-label="清除内容"
      >
        <AppIcon name="delete_sweep" size={20} />
      </button>

      <div className={dividerClass} />

      <button
        type="button"
        onClick={() => (mergeActive ? grid()?.unmergeSelection() : grid()?.mergeSelection())}
        disabled={!editingEnabled || !hasSelection || perms?.formatCells === false || (!selection?.canMerge && !selection?.canUnmerge)}
        className={iconBtnClass}
        title={mergeActive ? '取消合并' : '合并所选单元格'}
        aria-label={mergeActive ? '取消合并' : '合并所选单元格'}
      >
        <AppIcon name={mergeActive ? 'split_cells' : 'merge_cells'} size={20} />
      </button>

      <div className={dividerClass} />

      <WorkbenchDropDown
        disabled={!editReady}
        buttonAriaLabel="插入行列"
        buttonTitle="插入行列"
        buttonClassName={dropBtnClass}
        buttonContent={
          <>
            <span>插入</span>
            <AppIcon name="arrow_drop_down" size={16} />
          </>
        }
      >
        <WorkbenchDropDownItem
          className={itemClass}
          disabled={perms?.insertRows === false}
          onClick={() => grid()?.insertRowsAbove()}
        >
          <AppIcon name="arrow_up_to_line" size={17} className="text-text-secondary" />
          <span>在上方插入行</span>
        </WorkbenchDropDownItem>
        <WorkbenchDropDownItem
          className={itemClass}
          disabled={perms?.insertRows === false}
          onClick={() => grid()?.insertRowsBelow()}
        >
          <AppIcon name="arrow_down_to_line" size={17} className="text-text-secondary" />
          <span>在下方插入行</span>
        </WorkbenchDropDownItem>
        <WorkbenchDropDownDivider />
        <WorkbenchDropDownItem
          className={itemClass}
          disabled={perms?.insertCols === false}
          onClick={() => grid()?.insertColsLeft()}
        >
          <AppIcon name="arrow_left_to_line" size={17} className="text-text-secondary" />
          <span>在左侧插入列</span>
        </WorkbenchDropDownItem>
        <WorkbenchDropDownItem
          className={itemClass}
          disabled={perms?.insertCols === false}
          onClick={() => grid()?.insertColsRight()}
        >
          <AppIcon name="arrow_right_to_line" size={17} className="text-text-secondary" />
          <span>在右侧插入列</span>
        </WorkbenchDropDownItem>
      </WorkbenchDropDown>

      <WorkbenchDropDown
        disabled={!editReady}
        buttonAriaLabel="删除行列"
        buttonTitle="删除行列"
        buttonClassName={dropBtnClass}
        buttonContent={
          <>
            <span>删除</span>
            <AppIcon name="arrow_drop_down" size={16} />
          </>
        }
      >
        <WorkbenchDropDownItem
          className={itemClass}
          disabled={perms?.deleteRows === false}
          onClick={() => grid()?.removeRows()}
        >
          <AppIcon name="delete_outline" size={17} className="text-text-secondary" />
          <span>删除所选行</span>
        </WorkbenchDropDownItem>
        <WorkbenchDropDownItem
          className={itemClass}
          disabled={perms?.deleteCols === false}
          onClick={() => grid()?.removeCols()}
        >
          <AppIcon name="delete_outline" size={17} className="text-text-secondary" />
          <span>删除所选列</span>
        </WorkbenchDropDownItem>
      </WorkbenchDropDown>

      <WorkbenchDropDown
        disabled={!editReady}
        buttonAriaLabel="行高列宽"
        buttonTitle="行高列宽"
        buttonClassName={dropBtnClass}
        buttonContent={
          <>
            <span>尺寸</span>
            <AppIcon name="arrow_drop_down" size={16} />
          </>
        }
      >
        <WorkbenchDropDownItem
          className={itemClass}
          disabled={perms?.formatRows === false}
          onClick={() => grid()?.openRowSizeModal()}
        >
          <span>行高…</span>
        </WorkbenchDropDownItem>
        <WorkbenchDropDownItem
          className={itemClass}
          disabled={perms?.formatCols === false}
          onClick={() => grid()?.openColSizeModal()}
        >
          <span>列宽…</span>
        </WorkbenchDropDownItem>
      </WorkbenchDropDown>
    </div>
  )
}
