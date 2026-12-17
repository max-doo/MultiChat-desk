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
      <div className="px-3 py-2 text-label font-medium text-text-secondary">发送到</div>
      <div className="max-h-[280px] overflow-y-auto px-1.5 pb-1.5">
        {targets.map((target) => (
          <button
            key={target.id}
            type="button"
            onClick={() => onPick(target)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/5"
          >
            <span className={`flex h-6 w-6 shrink-0 items-center justify-center ${target.kind === 'agent' ? 'text-primary' : 'text-gray-500 dark:text-gray-400'}`}>
              <AppIcon name={target.kind === 'agent' ? 'smart_toy' : 'send'} size={16} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-body font-medium text-text-primary">{target.label}</span>
              {target.detail && (
                <span className="block truncate text-caption text-text-secondary">{target.detail}</span>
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
        <div className="px-3 py-2 text-label font-medium text-text-secondary">保存到工作区</div>
        <div className="max-h-[280px] overflow-y-auto px-1.5 pb-1.5">
          {orderedRoots.length === 0 && (
            <div className="px-3 py-4 text-center text-caption text-text-secondary/70">读取中…</div>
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
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                title={root}
              >
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center ${isDefault ? 'text-primary' : 'text-amber-500'}`}>
                  <AppIcon name={isDefault ? 'home' : 'folder'} size={17} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-body font-medium text-text-primary">{basenameOf(root)}</span>
                    {isDefault && (
                      <span className="shrink-0 rounded-full bg-primary-fill/15 px-1.5 py-0.5 text-tiny font-semibold text-primary">预设</span>
                    )}
                    {isLast && (
                      <span className="shrink-0 rounded-full bg-black/[0.06] dark:bg-white/10 px-1.5 py-0.5 text-tiny text-text-secondary">上次</span>
                    )}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className={`shrink-0 text-caption ${isOpen ? 'text-emerald-600 dark:text-emerald-400' : 'text-text-secondary/60'}`}>
                      {isOpen ? '已打开' : '未打开'}
                    </span>
                    <span className="truncate font-mono text-caption text-text-secondary/70">{root}</span>
                  </span>
                </span>
                <AppIcon name="chevron_right" size={16} className="shrink-0 text-gray-300" />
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
          className="flex h-6 w-6 items-center justify-center rounded-md text-gray-500 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/10"
          title="返回工作区列表"
        >
          <AppIcon name="chevron_left" size={17} />
        </button>
        <div className="min-w-0 flex-1 truncate px-1 text-label font-medium text-text-secondary">
          {basenameOf(noteWorkspace)}
        </div>
      </div>
      <div className="max-h-[280px] overflow-y-auto px-1.5 pb-1.5">
        {noteFoldersError && (
          <div className="px-3 py-2 text-caption text-rose-500">{noteFoldersError}</div>
        )}
        {noteFolders === null && !noteFoldersError && (
          <div className="px-3 py-4 text-center text-caption text-text-secondary/70">读取中…</div>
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
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 disabled:opacity-60 dark:hover:bg-white/5"
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center text-primary">
                    <AppIcon name="home" size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-body font-medium text-text-primary">根目录</span>
                      {isLastRoot && (
                        <span className="shrink-0 rounded-full bg-black/[0.06] dark:bg-white/10 px-1.5 py-0.5 text-tiny text-text-secondary">上次</span>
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
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-black/5 disabled:opacity-60 dark:hover:bg-white/5"
                  title={folder.path}
                >
                  <span style={{ width: folder.depth * 14 }} className="shrink-0" aria-hidden="true" />
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center text-amber-500">
                    <AppIcon name="folder" size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-body font-medium text-text-primary">{folder.name}</span>
                      {isLast && (
                        <span className="shrink-0 rounded-full bg-black/[0.06] dark:bg-white/10 px-1.5 py-0.5 text-tiny text-text-secondary">上次</span>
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
          ? 'border-emerald-200/80 bg-emerald-50/95 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300'
          : toast.type === 'error'
            ? 'border-rose-200/80 bg-rose-50/95 text-rose-600 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300'
            : 'border-gray-200/80 bg-white/95 text-gray-600 dark:border-white/10 dark:bg-neutral-800/95 dark:text-gray-300'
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
