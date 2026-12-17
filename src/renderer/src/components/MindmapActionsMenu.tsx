// 导图「更多」操作菜单：导出 Markdown/PNG/SVG、在文件夹中显示、新建、删除。
// 各导图宿主（自由工作台导图面板、文件标签页编辑器、独立面板）共用同一套
// 菜单项渲染契约——会话面板版本列表属私有逻辑，不在此复用范围。
import type { ReactNode } from 'react'
import CustomDropdown from './CustomDropdown'
import { AppIcon } from './icons/AppIcon'

export interface MindmapActionsMenuProps {
  disabled?: boolean
  onNewBlank?: () => void
  onExportMarkdown?: () => void
  onExportPng?: () => void
  onExportSvg?: () => void
  onExportFreemind?: () => void
  onRevealInFolder?: () => void
  onDelete?: () => void
}

export default function MindmapActionsMenu({
  disabled = false,
  onNewBlank,
  onExportMarkdown,
  onExportPng,
  onExportSvg,
  onExportFreemind,
  onRevealInFolder,
  onDelete
}: MindmapActionsMenuProps): JSX.Element {
  return (
    <CustomDropdown
      value={null}
      onChange={() => {}}
      hideArrow
      dropdownWidth="w-60 !left-auto right-0 !z-50 !max-h-[min(540px,85vh)]"
      buttonClassName="h-7 w-7 rounded-lg text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/[0.08] reader-dark:hover:bg-white/[0.08] active:bg-black/[0.08] dark:active:bg-white/[0.12] reader-dark:active:bg-white/[0.12] flex items-center justify-center transition-colors no-drag"
      renderButton={() => (
        <AppIcon name="more_horiz" size={20} title="导图选项" />
      )}
      renderContent={close => {
        const renderItem = ({
          icon,
          label,
          onClick,
          itemDisabled = false,
          danger = false,
          title,
          extra
        }: {
          icon: string
          label: string
          onClick: () => void
          itemDisabled?: boolean
          danger?: boolean
          title?: string
          extra?: ReactNode
        }) => (
          <button
            type="button"
            disabled={itemDisabled}
            title={title || label}
            onClick={onClick}
            className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors text-left group select-none disabled:opacity-40 disabled:cursor-not-allowed ${
              danger
                ? 'text-red-600 hover:bg-red-50 active:bg-red-100/70 dark:text-red-400 dark:hover:bg-red-500/10 dark:active:bg-red-500/20 reader-dark:text-red-400 reader-dark:hover:bg-red-500/10 reader-dark:active:bg-red-500/20'
                : 'text-text-primary hover:bg-black/5 active:bg-black/[0.08] dark:hover:bg-white/[0.08] dark:active:bg-white/[0.12] reader-dark:hover:bg-white/[0.08] reader-dark:active:bg-white/[0.12]'
            }`}
          >
            <AppIcon name={icon} size={17} className={`shrink-0 transition-colors ${
              danger
                ? 'text-red-500 group-hover:text-red-600 dark:text-red-400 dark:group-hover:text-red-300 reader-dark:text-red-400 reader-dark:group-hover:text-red-300'
                : 'text-text-secondary group-hover:text-text-primary'
            }`} />
            <span className="truncate flex-1">{label}</span>
            {extra}
          </button>
        )

        return (
          <div className="p-1 space-y-0.5">
            {onNewBlank && renderItem({
              icon: 'add',
              label: '新建空白导图',
              itemDisabled: disabled,
              onClick: () => {
                close()
                onNewBlank()
              }
            })}
            {(onExportMarkdown || onExportPng || onExportSvg || onExportFreemind || onRevealInFolder) && (
              <>
                {onNewBlank && <div className="my-1 border-t border-black/5 dark:border-white/10 reader-dark:border-white/10" />}
                {onExportMarkdown && renderItem({
                  icon: 'description',
                  label: '导出 Markdown',
                  title: '可导入幕布和 XMind',
                  onClick: () => {
                    close()
                    onExportMarkdown()
                  }
                })}
                {onExportPng && renderItem({
                  icon: 'image',
                  label: '导出图片（PNG）',
                  onClick: () => {
                    close()
                    onExportPng()
                  }
                })}
                {onExportSvg && renderItem({
                  icon: 'code',
                  label: '导出图片（SVG）',
                  onClick: () => {
                    close()
                    onExportSvg()
                  }
                })}
                {onExportFreemind && renderItem({
                  icon: 'account_tree',
                  label: '导出 Freemind（.mm）',
                  title: '可导入幕布和 XMind',
                  onClick: () => {
                    close()
                    onExportFreemind()
                  }
                })}
                {onRevealInFolder && renderItem({
                  icon: 'folder_open',
                  label: '在文件夹中显示',
                  onClick: () => {
                    close()
                    onRevealInFolder()
                  }
                })}
              </>
            )}
            {onDelete && (
              <>
                <div className="my-1 border-t border-black/5 dark:border-white/10 reader-dark:border-white/10" />
                {renderItem({
                  icon: 'delete_outline',
                  label: '删除导图',
                  danger: true,
                  itemDisabled: disabled,
                  onClick: () => {
                    close()
                    onDelete()
                  }
                })}
              </>
            )}
          </div>
        )
      }}
    />
  )
}
