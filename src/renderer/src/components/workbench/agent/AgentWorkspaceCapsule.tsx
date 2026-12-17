import { useMemo, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import {
  useAgentSessionApi,
  useAgentSessionStore,
  useAgentWorkspacePath,
  useAgentWorkspaceSnapshot
} from '../../../store/agentSessionStore'
import { isFileMentioned, normalizePath, resolveAbsolute } from './filePathUtils'
import { AgentPopover } from './AgentPopover'
import { FileChipIcon } from '../WorkbenchFileChip'

/**
 * Agent 输入框右上角合并单胶囊（设计文档 2.3）：
 * `[📁 工作空间名 ▾ | [EXT] 文件名 👁]` 两段式——左侧切换 Agent 工作空间，
 * 右侧眼睛开关当前文档感知（关闭呈删除线灰态）。
 *
 * 严格跨区隔离：仅当注入快照的文档 vault 与 Agent 当前工作区
 * normalizePath 相等时才显示右侧文档段；无文档或跨区时胶囊收敛为单段。
 * 自由工作台实例经 workspaceSwitchHandler 注入切换执行器；
 * legacy 侧边栏未注入时回退全局 setWorkspaceFolder（旧行为零回归）。
 */
export function AgentWorkspaceCapsule(): JSX.Element | null {
  const workspacePath = useAgentWorkspacePath()
  const snapshot = useAgentWorkspaceSnapshot()
  const activeDocContextEnabled = useAgentSessionStore((s) => s.activeDocContextEnabled)
  const toggleActiveDocContextEnabled = useAgentSessionStore((s) => s.toggleActiveDocContextEnabled)
  const composerInput = useAgentSessionStore((s) => s.composerInput)
  const attachments = useAgentSessionStore((s) => s.attachments)
  const defaultWorkspacePath = useWorkbenchStore((s) => s.defaultWorkspacePath)
  const recentWorkspaces = useWorkbenchStore((s) => s.recentWorkspaces)
  const legacySetWorkspaceFolder = useWorkbenchStore((s) => s.setWorkspaceFolder)
  const agentApi = useAgentSessionApi()

  const [menuOpen, setMenuOpen] = useState(false)
  const [copiedPath, setCopiedPath] = useState<string | null>(null)

  const vaultName = useMemo(() => {
    if (!workspacePath) return ''
    const parts = workspacePath.replace(/[/\\]+$/, '').split(/[/\\]/)
    return parts[parts.length - 1] || workspacePath
  }, [workspacePath])

  // 跨区隔离核心：快照中的文档必须属于 Agent 当前工作区，
  // 不等（或任一为 null）即视为无文档——右侧段隐藏且 prompt 注入同步为空。
  const sameVault = Boolean(
    workspacePath &&
      snapshot.workspacePath &&
      normalizePath(snapshot.workspacePath) === normalizePath(workspacePath)
  )
  const activeFilePath = sameVault ? snapshot.activeFilePath : null
  const activeFileName = activeFilePath ? activeFilePath.split(/[/\\]/).pop() || activeFilePath : ''
  const activeFileAbsPath =
    activeFilePath && workspacePath ? resolveAbsolute(workspacePath, activeFilePath) : activeFilePath || ''
  // 已被显式 @ 提及/附加时隐藏文档段：此时感知开关对注入不再生效，
  // 展示眼睛会给用户「关掉就能屏蔽」的错误预期。
  const activeFileAlreadyMentioned = Boolean(
    activeFileAbsPath &&
      (isFileMentioned(composerInput, activeFileAbsPath, workspacePath) ||
        attachments.some((p) => {
          const abs = workspacePath ? resolveAbsolute(workspacePath, p) : p
          return normalizePath(abs) === normalizePath(activeFileAbsPath)
        }))
  )
  const showDocSegment = Boolean(activeFilePath && !activeFileAlreadyMentioned)

  if (!workspacePath) return null

  const handlePickWorkspace = (path: string): void => {
    setMenuOpen(false)
    if (normalizePath(path) === normalizePath(workspacePath)) return
    const state = agentApi.getState()
    if (state.workspaceSwitchHandler) {
      state.workspaceSwitchHandler(path)
    } else {
      const name = path.split(/[/\\]/).filter(Boolean).pop() || path
      void legacySetWorkspaceFolder(path, name)
    }
  }

  const handleBrowseFolder = (): void => {
    setMenuOpen(false)
    void window.api.workbench.selectFolder().then((res) => {
      if (res.success && res.data?.path) {
        handlePickWorkspace(res.data.path)
      }
    }).catch(() => undefined)
  }

  const handleCopyPath = (event: React.MouseEvent, path: string): void => {
    event.stopPropagation()
    void navigator.clipboard.writeText(path)
    setCopiedPath(path)
    window.setTimeout(() => {
      setCopiedPath((current) => (current === path ? null : current))
    }, 1500)
  }

  const handleOpenInSystem = (event: React.MouseEvent, path: string): void => {
    event.stopPropagation()
    void window.api.workbench.openInSystem(path, '')
  }

  const customWorkspaces = recentWorkspaces.filter((p) => p !== defaultWorkspacePath)

  const renderWorkspaceRow = (path: string, isPreset: boolean): JSX.Element => {
    const name = path.split(/[/\\]/).filter(Boolean).pop() || path
    const isCurrent = normalizePath(path) === normalizePath(workspacePath)
    return (
      <div
        key={path}
        className={`group flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors ${
          isCurrent ? 'bg-primary-fill/10' : 'hover:bg-black/5 dark:hover:bg-white/5'
        }`}
      >
        <div
          className={`flex h-6 w-6 shrink-0 items-center justify-center ${
            isPreset ? 'text-primary' : 'text-amber-500'
          }`}
        >
          <AppIcon name={isPreset ? 'home' : 'folder'} size={19} />
        </div>
        <button
          type="button"
          onClick={() => handlePickWorkspace(path)}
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
          <div className="truncate font-mono text-caption text-text-secondary">{path}</div>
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
              onClick={(e) => handleOpenInSystem(e, path)}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/10 hover:text-text-primary dark:hover:bg-white/10"
              title="在系统文件管理器中打开"
            >
              <AppIcon name="open_in_new" size={15} />
            </button>
            <button
              type="button"
              onClick={(e) => handleCopyPath(e, path)}
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/10 hover:text-text-primary dark:hover:bg-white/10"
              title={copiedPath === path ? '已复制路径' : '复制绝对路径'}
            >
              {copiedPath === path ? (
                <AppIcon name="check" size={15} className="text-emerald-500" />
              ) : (
                <AppIcon name="content_copy" size={15} />
              )}
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="mb-1.5 flex justify-end">
      <div
        className="inline-flex max-w-full items-stretch rounded-full border border-slate-200/90 bg-white/90 text-label shadow-sm backdrop-blur-sm transition-colors dark:border-white/10 dark:bg-slate-800/90"
        data-agent-workspace-capsule="true"
      >
        {/* 左段：工作空间切换 */}
        <span className="relative inline-flex min-w-0">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className={`flex min-w-0 items-center gap-1.5 rounded-l-full py-0.5 pl-2.5 pr-2 text-text-primary transition-colors hover:bg-black/[0.04] dark:text-gray-200 dark:hover:bg-white/[0.06] ${
              showDocSegment ? '' : 'rounded-r-full'
            }`}
            title={workspacePath}
          >
            <AppIcon name="folder_open" size={14} className="shrink-0 text-amber-500" />
            <span className="agent-capsule-vault-name max-w-[140px] truncate font-medium leading-4">{vaultName}</span>
            <AppIcon
              name="unfold_more"
              size={13}
              className="shrink-0 text-text-secondary/70"
            />
          </button>
          <AgentPopover
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            align="right"
            placement="top"
            className="flex max-h-[60vh] w-72 flex-col text-text-primary"
          >
            <div className="flex items-center justify-between border-b border-gray-100 px-3.5 py-2.5 dark:border-gray-700/60">
              <span className="text-body font-semibold tracking-tight text-text-primary dark:text-gray-100">
                切换工作区
              </span>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-1.5 text-body">
              {defaultWorkspacePath && renderWorkspaceRow(defaultWorkspacePath, true)}
              {defaultWorkspacePath && customWorkspaces.length > 0 && (
                <div className="my-1 border-t border-black/5 dark:border-white/5" />
              )}
              {customWorkspaces.map((p) => renderWorkspaceRow(p, false))}
              {customWorkspaces.length === 0 && !defaultWorkspacePath && (
                <div className="px-3 py-6 text-center text-label text-text-secondary/70">
                  暂无历史工作区
                </div>
              )}
            </div>
            <div className="border-t border-black/5 p-2.5 dark:border-white/5">
              <button
                type="button"
                onClick={handleBrowseFolder}
                className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg bg-primary-fill px-3 text-label font-medium text-white shadow-sm transition-colors hover:bg-primary-fill/90"
              >
                <AppIcon name="folder_open" size={16} />
                <span>打开本地文件夹…</span>
              </button>
            </div>
          </AgentPopover>
        </span>

        {/* 右段：同区文档感知开关（跨区/无文档时整段隐藏，胶囊收敛为单段） */}
        {showDocSegment && activeFilePath && (
          <>
            <span className="my-1 w-px shrink-0 bg-black/10 dark:bg-white/10" aria-hidden="true" />
            <span
              className={`flex min-w-0 items-center gap-1.5 py-0.5 pl-2 pr-1 ${
                activeDocContextEnabled
                  ? 'text-text-primary dark:text-gray-200'
                  : 'text-text-secondary dark:text-slate-400'
              }`}
            >
              <FileChipIcon
                absPath={activeFileAbsPath}
                name={activeFileName}
                size={14}
                className={activeDocContextEnabled ? 'shrink-0' : 'shrink-0 opacity-50'}
              />
              <span
                className={`agent-capsule-doc-name max-w-[140px] truncate leading-4 ${
                  activeDocContextEnabled ? '' : 'line-through opacity-60'
                }`}
                title={activeFilePath}
              >
                {activeFileName}
              </span>
              {snapshot.isDirty && activeDocContextEnabled && (
                <span
                  className="agent-capsule-dirty-badge inline-flex h-4 shrink-0 items-center rounded-full bg-amber-100 px-1.5 text-caption font-medium leading-none text-amber-700 dark:bg-amber-500/20 dark:text-amber-300"
                  title="当前文档有未保存修改"
                >
                  未保存
                </span>
              )}
              <button
                type="button"
                onClick={toggleActiveDocContextEnabled}
                className={`shrink-0 rounded-full p-0.5 transition-colors ${
                  activeDocContextEnabled
                    ? 'text-primary hover:bg-primary-fill/10'
                    : 'text-text-secondary hover:bg-black/5 dark:hover:bg-white/10'
                }`}
                title={
                  activeDocContextEnabled
                    ? `Agent 可感知当前文档（${activeFilePath}），点击屏蔽`
                    : `已屏蔽当前文档感知（${activeFilePath}），点击恢复`
                }
              >
                <AppIcon name={activeDocContextEnabled ? 'visibility' : 'visibility_off'} size={14} />
              </button>
            </span>
          </>
        )}
      </div>
    </div>
  )
}
