// 网页剪藏两级菜单的内容组件（容器定位由宿主决定）：
// - WebClipSendMenuContent：多目标时的发送目标列表；
// - WebClipNoteMenuContent：保存为笔记的工作区 → 子文件夹两级菜单；
// - WebClipToastPill：结果提示 pill（absolute/fixed 由宿主传入 className 决定）。

import { AppIcon } from '../icons/AppIcon'
import type { WebClipController, WebClipTarget, WebClipToast } from './useWebClipController'
import { basenameOf, normalizeRoot } from './useWebClipController'

export function WebClipSendMenuContent({
  targets,
  onPick
}: {
  targets: WebClipTarget[]
  onPick: (target: WebClipTarget) => void
}): JSX.Element {
  return (
    <>
      <div className="px-3 py-2 text-label font-medium text-fg-muted">发送到</div>
      <div className="max-h-[280px] overflow-y-auto px-1.5 pb-1.5">
        {targets.map((target) => (
          <button
            key={target.id}
            type="button"
            onClick={() => onPick(target)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-hover"
          >
            <span className={`flex h-6 w-6 shrink-0 items-center justify-center ${target.kind === 'agent' ? 'text-primary' : 'text-fg-muted'}`}>
              <AppIcon name={target.kind === 'agent' ? 'smart_toy' : 'send'} size={16} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-medium text-fg-primary">{target.label}</span>
              {target.detail && (
                <span className="block truncate text-caption text-fg-muted">{target.detail}</span>
              )}
            </span>
          </button>
        ))}
      </div>
    </>
  )
}

export function WebClipNoteMenuContent({
  controller
}: {
  controller: WebClipController
}): JSX.Element {
  const {
    orderedRoots,
    defaultRoot,
    openRoots,
    lastTarget,
    noteWorkspace,
    enterFolderLevel,
    exitFolderLevel,
    noteFolders,
    noteFoldersError,
    noteSaving,
    saveNote
  } = controller

  if (noteWorkspace === null) {
    return (
      <>
        <div className="px-3 py-2 text-label font-medium text-fg-muted">保存到工作区</div>
        <div className="max-h-[280px] overflow-y-auto px-1.5 pb-1.5">
          {orderedRoots.length === 0 && (
            <div className="px-3 py-4 text-center text-caption text-fg-muted/70">读取中…</div>
          )}
          {orderedRoots.map((root) => {
            const isDefault = defaultRoot === root
            const isOpen = openRoots.has(normalizeRoot(root))
            const isLast = Boolean(lastTarget && normalizeRoot(lastTarget.workspace) === normalizeRoot(root))
            return (
              <button
                key={root}
                type="button"
                onClick={() => enterFolderLevel(root)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-hover"
                title={root}
              >
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center ${isDefault ? 'text-primary' : 'text-accent-amber'}`}>
                  <AppIcon name={isDefault ? 'home' : 'folder'} size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-body font-medium text-fg-primary">{basenameOf(root)}</span>
                    {isDefault && (
                      <span className="shrink-0 rounded-full bg-primary-fill/15 px-1.5 py-0.5 text-tiny font-semibold text-primary">预设</span>
                    )}
                    {isLast && (
                      <span className="shrink-0 rounded-full bg-surface-hover px-1.5 py-0.5 text-tiny text-fg-muted">上次</span>
                    )}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className={`shrink-0 text-caption ${isOpen ? 'text-success' : 'text-fg-muted/60'}`}>
                      {isOpen ? '已打开' : '未打开'}
                    </span>
                    <span className="truncate font-mono text-caption text-fg-muted/70">{root}</span>
                  </span>
                </span>
                <AppIcon name="chevron_right" size={16} className="shrink-0 text-fg-subtle" />
              </button>
            )
          })}
        </div>
      </>
    )
  }

  return (
    <>
      <div className="flex items-center gap-1 px-1.5 py-1.5">
        <button
          type="button"
          onClick={exitFolderLevel}
          className="flex h-6 w-6 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover"
          title="返回工作区列表"
        >
          <AppIcon name="chevron_left" size={17} />
        </button>
        <div className="min-w-0 flex-1 truncate px-1 text-label font-medium text-fg-muted">
          {basenameOf(noteWorkspace)}
        </div>
      </div>
      <div className="max-h-[280px] overflow-y-auto px-1.5 pb-1.5">
        {noteFoldersError && (
          <div className="px-3 py-2 text-caption text-danger">{noteFoldersError}</div>
        )}
        {noteFolders === null && !noteFoldersError && (
          <div className="px-3 py-4 text-center text-caption text-fg-muted/70">读取中…</div>
        )}
        {noteFolders !== null && (
          <>
            {(() => {
              const isLastRoot = Boolean(
                lastTarget &&
                normalizeRoot(lastTarget.workspace) === normalizeRoot(noteWorkspace) &&
                lastTarget.folder === ''
              )
              return (
                <button
                  type="button"
                  disabled={noteSaving}
                  onClick={() => saveNote(noteWorkspace, '')}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-subtle disabled:opacity-60"
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center text-primary">
                    <AppIcon name="home" size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-body font-medium text-fg-primary">根目录</span>
                      {isLastRoot && (
                        <span className="shrink-0 rounded-full bg-surface-hover px-1.5 py-0.5 text-tiny text-fg-muted">上次</span>
                      )}
                    </span>
                  </span>
                </button>
              )
            })()}
            {noteFolders.map((folder) => {
              const isLast = Boolean(
                lastTarget &&
                normalizeRoot(lastTarget.workspace) === normalizeRoot(noteWorkspace) &&
                lastTarget.folder === folder.path
              )
              return (
                <button
                  key={folder.path}
                  type="button"
                  disabled={noteSaving}
                  onClick={() => saveNote(noteWorkspace, folder.path)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-subtle disabled:opacity-60"
                  title={folder.path}
                >
                  <span style={{ width: folder.depth * 14 }} className="shrink-0" aria-hidden="true" />
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center text-accent-amber">
                    <AppIcon name="folder" size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-body font-medium text-fg-primary">{folder.name}</span>
                      {isLast && (
                        <span className="shrink-0 rounded-full bg-surface-hover px-1.5 py-0.5 text-tiny text-fg-muted">上次</span>
                      )}
                    </span>
                  </span>
                </button>
              )
            })}
          </>
        )}
      </div>
    </>
  )
}

export function WebClipToastPill({
  toast,
  className
}: {
  toast: WebClipToast
  /** 宿主定位类：面板内用 absolute，全局流程用 fixed */
  className: string
}): JSX.Element {
  return (
    <div
      className={`pointer-events-none z-popover flex max-w-[85%] items-center gap-1.5 rounded-full border px-3 py-1.5 shadow-lg ${className} ${
        toast.type === 'success'
          ? 'border-success/30 bg-success/10 text-success'
          : toast.type === 'error'
            ? 'border-danger/30 bg-danger/10 text-danger'
            : 'border-border-subtle bg-surface-panel text-fg-secondary'
      }`}
      role="status"
    >
      <AppIcon
        name={toast.type === 'success' ? 'check' : toast.type === 'error' ? 'error' : 'bolt'}
        size={13}
        className="shrink-0"
      />
      <span className="truncate text-caption">{toast.message}</span>
    </div>
  )
}
