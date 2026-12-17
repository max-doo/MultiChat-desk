import { AppIcon } from '../../icons/AppIcon'
import WorkbenchDropDown, { WorkbenchDropDownItem } from '../WorkbenchDropDown'

export type EpubEditSubMode = 'visual' | 'source'

export interface EpubVisualFormatState {
  bold: boolean
  italic: boolean
  underline: boolean
  strikeThrough: boolean
  blockTag: 'p' | 'h1' | 'h2' | 'h3' | 'blockquote'
}

interface EpubVisualEditToolbarProps {
  subMode: EpubEditSubMode
  canUndo: boolean
  canRedo: boolean
  formats: EpubVisualFormatState
  onSubModeChange: (next: EpubEditSubMode) => void
  onUndo: () => void
  onRedo: () => void
  onExec: (command: string) => void
  onFormatBlock: (tag: 'p' | 'h1' | 'h2' | 'h3' | 'blockquote') => void
  onHighlight: (color: string | null) => void
  onInsertImage: () => void
}

const BLOCK_OPTIONS: Array<{ tag: EpubVisualFormatState['blockTag']; label: string }> = [
  { tag: 'p', label: '正文' },
  { tag: 'h1', label: '一级标题' },
  { tag: 'h2', label: '二级标题' },
  { tag: 'h3', label: '三级标题' },
  { tag: 'blockquote', label: '引用' }
]

const HIGHLIGHT_OPTIONS: Array<{ label: string; color: string | null; swatch: string }> = [
  { label: '暖黄高亮', color: 'rgba(253, 224, 71, 0.55)', swatch: '#fde047' },
  { label: '浅绿高亮', color: 'rgba(134, 239, 172, 0.5)', swatch: '#86efac' },
  { label: '粉红高亮', color: 'rgba(249, 168, 212, 0.5)', swatch: '#f9a8d4' },
  { label: '清除高亮', color: null, swatch: 'transparent' }
]

export default function EpubVisualEditToolbar({
  subMode,
  canUndo,
  canRedo,
  formats,
  onSubModeChange,
  onUndo,
  onRedo,
  onExec,
  onFormatBlock,
  onHighlight,
  onInsertImage
}: EpubVisualEditToolbarProps): JSX.Element {
  const iconBtn = (active = false, disabled = false): string =>
    `w-7 h-7 flex items-center justify-center rounded-md transition-colors ${
      disabled
        ? 'opacity-40 cursor-not-allowed text-fg-disabled'
        : active
          ? 'bg-primary-fill/15 text-primary'
          : 'text-fg-secondary hover:bg-surface-hover hover:text-fg-primary'
    }`

  const currentBlockLabel =
    BLOCK_OPTIONS.find((item) => item.tag === formats.blockTag)?.label ?? '正文'

  return (
    <div className="h-10 px-3 border-b border-border-subtle bg-surface-panel flex items-center justify-between gap-2 shrink-0 select-none">
      {subMode === 'visual' ? (
        <div className="flex items-center gap-1 overflow-x-auto">
          <button
            type="button"
            disabled={!canUndo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onUndo}
            className={iconBtn(false, !canUndo)}
            title="撤销 (Ctrl+Z)"
            aria-label="撤销"
          >
            <AppIcon name="undo" size={16} />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onRedo}
            className={iconBtn(false, !canRedo)}
            title="重做 (Ctrl+Y)"
            aria-label="重做"
          >
            <AppIcon name="redo" size={16} />
          </button>

          <div className="w-px h-4 bg-border-subtle mx-1" />

          <WorkbenchDropDown
            buttonAriaLabel="段落样式"
            buttonTitle="段落样式"
            buttonClassName="h-7 px-2 flex items-center gap-1 rounded-md text-label text-fg-secondary hover:text-fg-primary hover:bg-surface-hover transition-colors"
            buttonContent={
              <>
                <span>{currentBlockLabel}</span>
                <AppIcon name="arrow_drop_down" size={14} />
              </>
            }
          >
            <div className="min-w-[120px]">
              {BLOCK_OPTIONS.map((opt) => (
                <WorkbenchDropDownItem
                  key={opt.tag}
                  onClick={() => onFormatBlock(opt.tag)}
                  className={`w-full text-left px-3 py-1.5 text-label flex items-center justify-between ${
                    formats.blockTag === opt.tag
                      ? 'bg-primary-fill/15 text-primary font-medium'
                      : 'text-fg-primary hover:bg-surface-hover'
                  }`}
                >
                  <span>{opt.label}</span>
                  {formats.blockTag === opt.tag && <AppIcon name="check" size={14} />}
                </WorkbenchDropDownItem>
              ))}
            </div>
          </WorkbenchDropDown>

          <div className="w-px h-4 bg-border-subtle mx-1" />

          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onExec('bold')}
            className={iconBtn(formats.bold)}
            title="加粗"
            aria-label="加粗"
          >
            <AppIcon name="format_bold" size={16} />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onExec('italic')}
            className={iconBtn(formats.italic)}
            title="斜体"
            aria-label="斜体"
          >
            <AppIcon name="format_italic" size={16} />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onExec('underline')}
            className={iconBtn(formats.underline)}
            title="下划线"
            aria-label="下划线"
          >
            <AppIcon name="format_underlined" size={16} />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onExec('strikeThrough')}
            className={iconBtn(formats.strikeThrough)}
            title="删除线"
            aria-label="删除线"
          >
            <AppIcon name="format_strikethrough" size={16} />
          </button>

          <WorkbenchDropDown
            buttonAriaLabel="荧光高亮"
            buttonTitle="文本高亮"
            buttonClassName="w-7 h-7 flex items-center justify-center rounded-md text-fg-secondary hover:bg-surface-hover hover:text-fg-primary transition-colors"
            buttonContent={<AppIcon name="ink_highlighter" size={16} />}
          >
            <div className="min-w-[132px]">
              {HIGHLIGHT_OPTIONS.map((opt) => (
                <WorkbenchDropDownItem
                  key={opt.label}
                  onClick={() => onHighlight(opt.color)}
                  className="w-full text-left px-3 py-1.5 text-label text-fg-primary hover:bg-surface-hover flex items-center gap-2"
                >
                  <span
                    className="w-3.5 h-3.5 rounded-sm border border-border-strong shrink-0"
                    style={{ background: opt.swatch }}
                  />
                  <span>{opt.label}</span>
                </WorkbenchDropDownItem>
              ))}
            </div>
          </WorkbenchDropDown>

          <div className="w-px h-4 bg-border-subtle mx-1" />

          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onExec('insertUnorderedList')}
            className={iconBtn()}
            title="无序列表"
            aria-label="无序列表"
          >
            <AppIcon name="format_list_bulleted" size={16} />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onExec('insertOrderedList')}
            className={iconBtn()}
            title="有序列表"
            aria-label="有序列表"
          >
            <AppIcon name="format_list_numbered" size={16} />
          </button>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onExec('removeFormat')}
            className={iconBtn()}
            title="清除行内格式"
            aria-label="清除行内格式"
          >
            <AppIcon name="format_clear" size={16} />
          </button>

          <div className="w-px h-4 bg-border-subtle mx-1" />

          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onInsertImage}
            className="h-7 px-2 flex items-center gap-1 rounded-md text-label text-fg-secondary hover:text-fg-primary hover:bg-surface-hover transition-colors"
            title="插入本地图片到当前章节"
          >
            <AppIcon name="image" size={15} />
            <span>插图</span>
          </button>
        </div>
      ) : (
        <div className="text-caption text-fg-muted">
          正在编辑本章 XHTML 源码（保存前会自动校验 XML 良构性）
        </div>
      )}

      {/* 右侧 可视化 / XHTML 源码 切换 */}
      <div className="p-0.5 rounded-lg bg-surface-subtle flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={() => onSubModeChange('visual')}
          className={`h-6 px-2 rounded-md text-label font-medium transition-colors ${
            subMode === 'visual'
              ? 'bg-surface text-fg-primary shadow-control'
              : 'text-fg-muted hover:text-fg-primary'
          }`}
        >
          可视化
        </button>
        <button
          type="button"
          onClick={() => onSubModeChange('source')}
          className={`h-6 px-2 rounded-md text-label font-medium transition-colors ${
            subMode === 'source'
              ? 'bg-surface text-fg-primary shadow-control'
              : 'text-fg-muted hover:text-fg-primary'
          }`}
        >
          XHTML 源码
        </button>
      </div>
    </div>
  )
}
