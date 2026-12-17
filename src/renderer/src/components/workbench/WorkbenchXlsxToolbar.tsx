/**
 * .xlsx 编辑工具栏：对齐 markdown/docx 编辑面的"顶部工具栏"形态。
 *
 * 内容取舍（最小充分，右键菜单/快捷键仍是全量入口）：
 * - 保存、复制、粘贴、清除内容、合并（合并/取消合并随选区语义切换）为直接按钮；
 * - 行列插入/删除/行高/列宽收进三个文字下拉（对齐 markdown 工具栏的紧凑表达）；
 * - v3：撤销/重做居最左（对齐 markdown 工具栏语义）；数字格式/粗斜下划线/字号/
 *   字体色/填充色作用于整个选区矩形，回显以选区左上角格样式为准（与粘贴落点同一坐标约定）。
 *
 * 行为语义：
 * - 预览模式下仅复制可用，其余编辑类控件整体置灰（编辑入口在右上角 switcher）；
 * - 行列操作目标为当前选区的行/列跨度（与网格右键横扫语义一致）；
 * - 操作本体全部由 WorkbenchDataTable 的 imperative handle 转发，与本组件零逻辑分叉。
 */
import { useCallback, useMemo } from 'react'
import type { RefObject } from 'react'
import { AppIcon } from '../icons/AppIcon'
import WorkbenchDropDown, { WorkbenchDropDownItem, WorkbenchDropDownDivider } from './WorkbenchDropDown'
import type { GridSelectionInfo, GridStructurePerms, WorkbenchDataTableHandle } from './WorkbenchDataTable'
import type { XlsxStyleDelta, XlsxTypedCellMeta } from '../../workers/officeXlsx.worker'
import { useWorkbenchPaneStoreApi } from '../../store/workbenchPaneContext'
import { modShortcutLabel, redoShortcutLabel, undoShortcutLabel } from '../../utils/shortcutLabels'

interface WorkbenchXlsxToolbarProps {
  /** 编辑模式（viewMode=edit 且文件可编辑） */
  editingEnabled: boolean
  selection: GridSelectionInfo | null
  perms: GridStructurePerms | null
  dirty: boolean
  saving: boolean
  gridRef: RefObject<WorkbenchDataTableHandle | null>
  canUndo: boolean
  canRedo: boolean
  onUndo: () => Promise<{ ok: boolean }>
  onRedo: () => Promise<{ ok: boolean }>
  onApplyStyle: (style: XlsxStyleDelta) => Promise<{ ok: boolean; error?: string }>
  /** 选区左上角格样式回显来源（toggle 激活态/下拉当前值） */
  cellMeta: Record<string, XlsxTypedCellMeta>
}

/** 数字格式预设（v3 §1）：label 进下拉，code 写文件 */
const NUMBER_FORMAT_PRESETS: { label: string; code: string }[] = [
  { label: '常规', code: 'General' },
  { label: '整数', code: '0' },
  { label: '两位小数', code: '0.00' },
  { label: '千分位', code: '#,##0' },
  { label: '百分比', code: '0.00%' },
  { label: '日期', code: 'yyyy-mm-dd' },
  { label: '文本', code: '@' }
]

const FONT_SIZE_PRESETS = [9, 10, 11, 12, 14, 16, 18]

/** 12 色紧凑色板（Excel 标准色板第一行同族） */
const COLOR_PALETTE = [
  '#000000', '#FFFFFF', '#434343', '#B7B7B7',
  '#FF0000', '#ED7D31', '#FFC000', '#70AD47',
  '#4472C4', '#7030A0', '#843C0C', '#FF6699'
]

export default function WorkbenchXlsxToolbar(props: WorkbenchXlsxToolbarProps): JSX.Element {
  const { editingEnabled, selection, perms, dirty, saving, gridRef, canUndo, canRedo, onUndo, onRedo, onApplyStyle, cellMeta } = props
  const wbStoreApi = useWorkbenchPaneStoreApi()

  const hasSelection = selection?.hasSelection === true
  const editReady = editingEnabled && hasSelection
  const styleReady = editReady && perms?.formatCells !== false

  // 选区左上角格样式（toggle 激活态/下拉当前值的回显来源）
  const anchorStyle = useMemo(() => {
    if (!selection?.hasSelection) return undefined
    return cellMeta[`${selection.rowSpan.start}:${selection.colSpan.start}`]?.style
  }, [cellMeta, selection])

  const anchorFormatLabel = useMemo(() => {
    const code = anchorStyle?.formatCode
    if (!code) return '常规'
    return NUMBER_FORMAT_PRESETS.find((preset) => preset.code === code)?.label ?? code
  }, [anchorStyle])

  const handleSave = useCallback(() => {
    void wbStoreApi.getState().saveActiveFile()
  }, [wbStoreApi])

  const grid = (): WorkbenchDataTableHandle | null => gridRef.current

  const applyStyle = useCallback(
    (style: XlsxStyleDelta) => {
      void onApplyStyle(style)
    },
    [onApplyStyle]
  )

  /** toggle 类：以选区左上角格当前状态取反为目标值，全选区统一应用（Excel 混合选区语义） */
  const toggleBold = useCallback(() => applyStyle({ bold: !anchorStyle?.bold }), [applyStyle, anchorStyle])
  const toggleItalic = useCallback(() => applyStyle({ italic: !anchorStyle?.italic }), [applyStyle, anchorStyle])
  const toggleUnderline = useCallback(() => applyStyle({ underline: !anchorStyle?.underline }), [applyStyle, anchorStyle])

  const iconBtnClass =
    'w-8 h-8 flex items-center justify-center rounded-md text-text-primary transition-colors hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed'
  const toggleBtnClass = (active: boolean): string =>
    `${iconBtnClass} ${active ? 'bg-black/10 dark:bg-white/20 reader-dark:bg-white/20' : ''}`
  const dropBtnClass =
    'h-8 px-2 flex items-center gap-0.5 rounded-md text-text-primary transition-colors text-body hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-not-allowed'
  const itemClass =
    'w-full text-left px-3 py-1.5 flex items-center gap-2 transition-colors text-text-primary hover:bg-black/5 dark:hover:bg-white/5 reader-dark:hover:bg-white/5 disabled:opacity-40 disabled:hover:bg-transparent disabled:cursor-not-allowed'
  const dividerClass = 'w-[1px] h-4 bg-black/10 dark:bg-white/10 reader-dark:bg-white/10 mx-1 shrink-0'
  const swatchBtnClass =
    'w-5 h-5 rounded-sm border border-black/15 dark:border-white/15 reader-dark:border-white/15 transition-transform hover:scale-110 disabled:opacity-40'

  const mergeActive = selection?.canUnmerge === true

  return (
    <div className="h-12 px-3 flex items-center gap-0.5 shrink-0 overflow-x-auto no-scrollbar backdrop-blur-md border-b bg-white/70 dark:bg-gray-800/70 reader-dark:bg-zinc-900/70 border-black/5 dark:border-white/5 reader-dark:border-white/5 select-none">
      <button
        type="button"
        onClick={() => void onUndo()}
        disabled={!editingEnabled || !canUndo}
        className={iconBtnClass}
        title={`撤销 (${undoShortcutLabel()})`}
        aria-label="撤销"
      >
        <AppIcon name="undo" size={20} />
      </button>
      <button
        type="button"
        onClick={() => void onRedo()}
        disabled={!editingEnabled || !canRedo}
        className={iconBtnClass}
        title={`重做 (${redoShortcutLabel()})`}
        aria-label="重做"
      >
        <AppIcon name="redo" size={20} />
      </button>

      <div className={dividerClass} />

      <button
        type="button"
        onClick={handleSave}
        disabled={!dirty || saving}
        className={iconBtnClass}
        title={`保存 (${modShortcutLabel('s')})`}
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
        title={`复制 (${modShortcutLabel('c')})`}
        aria-label="复制"
      >
        <AppIcon name="content_copy" size={20} />
      </button>
      <button
        type="button"
        onClick={() => grid()?.pasteClipboard()}
        disabled={!editReady}
        className={iconBtnClass}
        title={`粘贴 (${modShortcutLabel('v')})`}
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

      <WorkbenchDropDown
        disabled={!styleReady}
        buttonAriaLabel="数字格式"
        buttonTitle="数字格式"
        buttonClassName={dropBtnClass}
        buttonContent={
          <>
            <span className="max-w-24 truncate">{anchorFormatLabel}</span>
            <AppIcon name="arrow_drop_down" size={16} />
          </>
        }
      >
        {NUMBER_FORMAT_PRESETS.map((preset) => (
          <WorkbenchDropDownItem
            key={preset.code}
            className={itemClass}
            onClick={() => applyStyle({ numberFormat: preset.code })}
          >
            <span>{preset.label}</span>
            <span className="text-text-secondary text-label">{preset.code === 'General' ? '' : preset.code}</span>
          </WorkbenchDropDownItem>
        ))}
      </WorkbenchDropDown>

      <button
        type="button"
        onClick={toggleBold}
        disabled={!styleReady}
        className={toggleBtnClass(anchorStyle?.bold === true)}
        title="加粗"
        aria-label="加粗"
        aria-pressed={anchorStyle?.bold === true}
      >
        <AppIcon name="format_bold" size={20} />
      </button>
      <button
        type="button"
        onClick={toggleItalic}
        disabled={!styleReady}
        className={toggleBtnClass(anchorStyle?.italic === true)}
        title="倾斜"
        aria-label="倾斜"
        aria-pressed={anchorStyle?.italic === true}
      >
        <AppIcon name="format_italic" size={20} />
      </button>
      <button
        type="button"
        onClick={toggleUnderline}
        disabled={!styleReady}
        className={toggleBtnClass(anchorStyle?.underline === true)}
        title="下划线"
        aria-label="下划线"
        aria-pressed={anchorStyle?.underline === true}
      >
        <AppIcon name="format_underlined" size={20} />
      </button>

      <WorkbenchDropDown
        disabled={!styleReady}
        buttonAriaLabel="字号"
        buttonTitle="字号"
        buttonClassName={dropBtnClass}
        buttonContent={
          <>
            <span>{anchorStyle?.fontSize ?? ''}</span>
            <AppIcon name="arrow_drop_down" size={16} />
          </>
        }
      >
        {FONT_SIZE_PRESETS.map((size) => (
          <WorkbenchDropDownItem key={size} className={itemClass} onClick={() => applyStyle({ fontSize: size })}>
            <span>{size}</span>
          </WorkbenchDropDownItem>
        ))}
      </WorkbenchDropDown>

      <WorkbenchDropDown
        disabled={!styleReady}
        buttonAriaLabel="字体颜色"
        buttonTitle="字体颜色"
        buttonClassName={iconBtnClass}
        buttonContent={<AppIcon name="format_color_text" size={20} />}
      >
        <div className="grid grid-cols-6 gap-1.5 px-2 py-1.5">
          {COLOR_PALETTE.map((color) => (
            <WorkbenchDropDownItem
              key={color}
              className={swatchBtnClass}
              title={color}
              onClick={() => applyStyle({ fontColor: color })}
            >
              <span className="block w-full h-full rounded-sm" style={{ backgroundColor: color }} />
            </WorkbenchDropDownItem>
          ))}
        </div>
        <WorkbenchDropDownDivider />
        <WorkbenchDropDownItem className={itemClass} onClick={() => applyStyle({ fontColor: null })}>
          <span>清除颜色</span>
        </WorkbenchDropDownItem>
      </WorkbenchDropDown>

      <WorkbenchDropDown
        disabled={!styleReady}
        buttonAriaLabel="填充颜色"
        buttonTitle="填充颜色"
        buttonClassName={iconBtnClass}
        buttonContent={<AppIcon name="format_color_fill" size={20} />}
      >
        <div className="grid grid-cols-6 gap-1.5 px-2 py-1.5">
          {COLOR_PALETTE.map((color) => (
            <WorkbenchDropDownItem
              key={color}
              className={swatchBtnClass}
              title={color}
              onClick={() => applyStyle({ fillColor: color })}
            >
              <span className="block w-full h-full rounded-sm" style={{ backgroundColor: color }} />
            </WorkbenchDropDownItem>
          ))}
        </div>
        <WorkbenchDropDownDivider />
        <WorkbenchDropDownItem className={itemClass} onClick={() => applyStyle({ fillColor: null })}>
          <span>清除颜色</span>
        </WorkbenchDropDownItem>
      </WorkbenchDropDown>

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
