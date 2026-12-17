import { useState } from 'react'
import { AppIcon } from '../icons/AppIcon'
import { useWorkbenchStore } from '../../store/workbenchStore'

interface WorkspaceMenuContentProps {
  onClose: () => void
  onSwitch?: (path: string, name: string) => void | Promise<void>
  compact?: boolean
}

/**
 * 工作区切换菜单内容：文件面板底部入口与顶部 vault 下拉共用同一套列表、行操作和打开文件夹入口。
 * 自由工作台可注入面板级切换器，未注入时回退到当前 pane store 的 setWorkspaceFolder。
 */
export default function WorkspaceMenuContent({
  onClose,
  onSwitch,
  compact = false
}: WorkspaceMenuContentProps): JSX.Element {
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const defaultWorkspacePath = useWorkbenchStore((s) => s.defaultWorkspacePath)
  const recentWorkspaces = useWorkbenchStore((s) => s.recentWorkspaces)
  const setWorkspaceFolder = useWorkbenchStore((s) => s.setWorkspaceFolder)
  const removeRecentWorkspace = useWorkbenchStore((s) => s.removeRecentWorkspace)
  const selectWorkspaceFolder = useWorkbenchStore((s) => s.selectWorkspaceFolder)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)

  const switchWorkspace = (path: string, name: string): void => {
    onClose()
    if (onSwitch) {
      if (path !== workspacePath) void onSwitch(path, name)
    } else if (path !== workspacePath) {
      void setWorkspaceFolder(path, name)
    }
  }

  const handleCopyPath = (event: React.MouseEvent, path: string): void => {
    event.stopPropagation()
    void window.api.writeClipboardText(path).then((result) => {
      if (!result?.success) return
      setCopiedPath(path)
      window.setTimeout(() => {
        setCopiedPath((current) => (current === path ? null : current))
      }, 1500)
    })
  }

  const handleOpenInSystem = (event: React.MouseEvent, path: string): void => {
    event.stopPropagation()
    void window.api.workbench.openInSystem(path, '')
  }

  const handleRemove = (event: React.MouseEvent, path: string): void => {
    event.stopPropagation()
    removeRecentWorkspace(path)
  }

  const customWorkspaces = recentWorkspaces.filter((p) => p !== defaultWorkspacePath)

  const renderWorkspaceRow = (path: string, isPreset: boolean): JSX.Element => {
    const name = path.split(/[/\\]/).filter(Boolean).pop() || path
    const isCurrent = path === workspacePath
    return (
      <div
        key={path}
        className={`group flex items-center gap-2.5 rounded-lg ${compact ? 'px-2 py-1.5' : 'px-2.5 py-2'} transition-colors ${
          isCurrent ? 'bg-primary-fill/10' : 'hover:bg-black/5 dark:hover:bg-white/5'
        }`}
      >
        <div
          className={`flex shrink-0 items-center justify-center ${
            isPreset ? 'text-primary' : 'text-amber-500'
          }`}
        >
          <AppIcon name={isPreset ? 'home' : 'folder'} size={compact ? 16 : 19} />
        </div>
        <button
          type="button"
          onClick={() => switchWorkspace(path, name)}
          className="min-w-0 flex-1 text-left"
          title={path}
        >
          <div className="flex items-center gap-1.5">
            <span
              className={`truncate text-body ${
                isCurrent ? 'font-semibold text-text-primary' : 'font-medium text-text-primary'
              }`}
            >
              {name}
            </span>
            {isPreset && (
              <span className="shrink-0 rounded-full bg-primary-fill/15 px-1.5 py-0.5 text-tiny font-semibold text-primary">
                预设
              </span>
            )}
          </div>
          {!compact && <div className="truncate font-mono text-caption text-text-secondary">{path}</div>}
        </button>
        <div className="flex shrink-0 items-center">
          {isCurrent && (
            <div className="px-1 text-primary group-hover:hidden">
              <AppIcon name="check" size={19} />
            </div>
          )}
          <div className="hidden items-center gap-0.5 group-hover:flex">
            <button
              type="button"
              onClick={(event) => handleOpenInSystem(event, path)}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/10 hover:text-text-primary dark:hover:bg-white/10"
              title="在系统文件管理器中打开"
            >
              <AppIcon name="open_in_new" size={15} />
            </button>
            <button
              type="button"
              onClick={(event) => handleCopyPath(event, path)}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/10 hover:text-text-primary dark:hover:bg-white/10"
              title={copiedPath === path ? '已复制路径' : '复制绝对路径'}
            >
              {copiedPath === path ? (
                <AppIcon name="check" size={15} className="text-emerald-500" />
              ) : (
                <AppIcon name="content_copy" size={15} />
              )}
            </button>
            {!isPreset && (
              <button
                type="button"
                onClick={(event) => handleRemove(event, path)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/10 hover:text-rose-500 dark:hover:bg-white/10"
                title="从列表移除"
              >
                <AppIcon name="delete" size={15} />
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <>
      <div className={`flex min-h-0 flex-1 flex-col overflow-y-auto ${compact ? 'p-1' : 'p-1.5'} text-body`}>
        {defaultWorkspacePath && renderWorkspaceRow(defaultWorkspacePath, true)}
        {defaultWorkspacePath && <div className="my-1 border-t border-black/5 dark:border-white/5" />}
        {customWorkspaces.length === 0 && !workspacePath && (
          <div className={`${compact ? 'px-3 py-4' : 'px-3 py-6'} text-center text-label text-text-secondary/70`}>暂无历史工作区</div>
        )}
        {customWorkspaces.map((path) => renderWorkspaceRow(path, false))}
      </div>
      <div className={`border-t border-black/5 ${compact ? 'p-1.5' : 'p-2.5'} dark:border-white/5`}>
        <button
          type="button"
          onClick={() => {
            onClose()
            void selectWorkspaceFolder()
          }}
          className={`flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary-fill px-3 font-medium text-white shadow-sm transition-colors hover:bg-primary-fill/90 ${compact ? 'h-7 text-caption' : 'h-8 text-label'}`}
        >
          <AppIcon name="folder_open" size={compact ? 14 : 16} />
          <span>打开本地文件夹…</span>
        </button>
      </div>
    </>
  )
}
