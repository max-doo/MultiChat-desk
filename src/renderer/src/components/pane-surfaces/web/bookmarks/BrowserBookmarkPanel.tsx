import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  BrowserBookmarkFolder,
  BrowserBookmarkLink,
  BrowserBookmarkNode
} from '../../../../../../shared/types/browserBookmarks'
import { useBrowserBookmarksStore } from '../../../../store/browserBookmarksStore'
import ConfirmModal from '../../../ConfirmModal'
import { AppIcon } from '../../../icons/AppIcon'
import { SearchInput } from '../../../ui/FormControls'
import { BookmarkTextDialog, BrowserBookmarkImportDialog, type BookmarkTextDialogMode } from './BrowserBookmarkDialogs'
import {
  bookmarkHost,
  countBookmarkLinks,
  findFolderPath,
  findShortcutByUrl,
  searchBookmarks
} from './bookmarkUtils'
import { FaviconImage } from './FaviconImage'
import { BrowserHistoryPanel } from '../history/BrowserHistoryPanel'

export type BrowserLibraryPage = 'bookmarks' | 'history'

export interface BrowserBookmarkPanelProps {
  open: boolean
  anchorRect: DOMRect | null
  initialFolderId: string | null
  highlightId: string | null
  initialPage: BrowserLibraryPage
  onPageChange: (page: BrowserLibraryPage) => void
  onClose: () => void
  onNavigate: (url: string, disposition: 'current' | 'new-tab') => void
}

interface PromptState {
  mode: BookmarkTextDialogMode
  parentId?: string
  nodeId?: string
  title?: string
}

interface DeleteState {
  id: string
  title: string
  count: number
}

function sortedFolderChildren(folder: BrowserBookmarkFolder): BrowserBookmarkNode[] {
  const folders = folder.children.filter(
    (node): node is BrowserBookmarkFolder => node.kind === 'folder'
  )
  const links = folder.children.filter(
    (node): node is BrowserBookmarkLink => node.kind === 'link'
  )
  return [...folders, ...links]
}

function LinkRow({
  link,
  highlighted,
  onOpen,
  onPin,
  onRename,
  onDelete,
  pathLabel
}: {
  link: BrowserBookmarkLink
  highlighted: boolean
  onOpen: (disposition: 'current' | 'new-tab') => void
  onPin: () => void
  onRename: () => void
  onDelete: () => void
  pathLabel?: string
}): JSX.Element {
  const shortcuts = useBrowserBookmarksStore((state) => state.document?.shortcuts ?? [])
  const pinned = Boolean(findShortcutByUrl(shortcuts, link.url))

  return (
    <div
      className={`group flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06] ${
        highlighted ? 'bg-primary-fill/[0.08] ring-1 ring-primary/20' : ''
      }`}
    >
      <FaviconImage
        url={link.url}
        favicon={link.favicon}
        title={link.title}
        className="h-7 w-7 rounded-lg bg-primary-fill/10 p-0.5 text-primary"
      />
      <button
        type="button"
        onClick={() => onOpen('current')}
        className="min-w-0 flex-1 text-left"
      >
        <div className="truncate text-body text-text-primary">{link.title}</div>
        <div className="truncate text-caption text-text-secondary">
          {bookmarkHost(link.url)}
          {pathLabel ? ` · ${pathLabel}` : ''}
        </div>
      </button>
      <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <button
          type="button"
          onClick={onPin}
          disabled={pinned}
          title={pinned ? '已在常用访问中' : '添加到常用访问'}
          className={`flex h-6 w-6 items-center justify-center rounded-md ${
            pinned
              ? 'text-primary'
              : 'text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10'
          }`}
        >
          <AppIcon name="push_pin" size={14} />
        </button>
        <button
          type="button"
          onClick={() => onOpen('new-tab')}
          title="在新标签页中打开"
          className="flex h-6 w-6 items-center justify-center rounded-md text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
        >
          <AppIcon name="open_in_new" size={14} />
        </button>
        <button
          type="button"
          onClick={onRename}
          title="重命名"
          className="flex h-6 w-6 items-center justify-center rounded-md text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
        >
          <AppIcon name="edit" size={14} />
        </button>
        <button
          type="button"
          onClick={onDelete}
          title="删除书签"
          className="flex h-6 w-6 items-center justify-center rounded-md text-text-secondary hover:bg-rose-500/10 hover:text-rose-500"
        >
          <AppIcon name="delete" size={14} />
        </button>
      </div>
    </div>
  )
}

function FolderRow({
  folder,
  onEnter,
  onRename,
  onDelete
}: {
  folder: BrowserBookmarkFolder
  onEnter: () => void
  onRename: () => void
  onDelete: () => void
}): JSX.Element {
  const count = countBookmarkLinks(folder.children)

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onEnter}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onEnter()
        }
      }}
      className="group flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 outline-none transition-colors hover:bg-black/[0.04] focus-visible:ring-2 focus-visible:ring-primary/30 dark:hover:bg-white/[0.06]"
    >
      <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-300">
        <AppIcon name="folder_special" size={15} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-body text-text-primary">{folder.title}</div>
        <div className="text-caption text-text-secondary">{count} 条书签</div>
      </div>
      <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            onRename()
          }}
          title="重命名"
          className="flex h-6 w-6 items-center justify-center rounded-md text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
        >
          <AppIcon name="edit" size={14} />
        </button>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            onDelete()
          }}
          title="删除文件夹"
          className="flex h-6 w-6 items-center justify-center rounded-md text-text-secondary hover:bg-rose-500/10 hover:text-rose-500"
        >
          <AppIcon name="delete" size={14} />
        </button>
      </div>
      <AppIcon name="chevron_right" size={14} className="text-gray-300" />
    </div>
  )
}

export function BrowserBookmarkPanel({
  open,
  anchorRect,
  initialFolderId,
  highlightId,
  initialPage,
  onPageChange,
  onClose,
  onNavigate
}: BrowserBookmarkPanelProps): JSX.Element | null {
  const bookmarksDocument = useBrowserBookmarksStore((state) => state.document)
  const init = useBrowserBookmarksStore((state) => state.init)
  const addShortcut = useBrowserBookmarksStore((state) => state.addShortcut)
  const createFolder = useBrowserBookmarksStore((state) => state.createFolder)
  const renameNode = useBrowserBookmarksStore((state) => state.renameNode)
  const removeNode = useBrowserBookmarksStore((state) => state.removeNode)
  const error = useBrowserBookmarksStore((state) => state.error)
  const clearError = useBrowserBookmarksStore((state) => state.clearError)
  const [query, setQuery] = useState('')
  const [currentFolderId, setCurrentFolderId] = useState('')
  const [prompt, setPrompt] = useState<PromptState | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<DeleteState | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [page, setPage] = useState<BrowserLibraryPage>(initialPage)

  useEffect(() => {
    if (!open) return
    void init()
    setQuery('')
    setCurrentFolderId(initialFolderId ?? bookmarksDocument?.root.id ?? '')
    setPage(initialPage)
  }, [open, init, initialFolderId, initialPage, bookmarksDocument?.root.id])

  const changePage = (next: BrowserLibraryPage): void => {
    setPage(next)
    setQuery('')
    onPageChange(next)
  }

  useEffect(() => {
    if (!open || !bookmarksDocument || !currentFolderId) return
    if (!findFolderPath(bookmarksDocument.root, currentFolderId)) {
      setCurrentFolderId(bookmarksDocument.root.id)
    }
  }, [open, bookmarksDocument, currentFolderId])

  const folderPath = useMemo(
    () =>
      bookmarksDocument && currentFolderId
        ? findFolderPath(bookmarksDocument.root, currentFolderId)
        : null,
    [bookmarksDocument, currentFolderId]
  )
  const currentFolder = folderPath?.[folderPath.length - 1] ?? null
  const searchResults = useMemo(
    () =>
      bookmarksDocument && query.trim()
        ? searchBookmarks(bookmarksDocument.root, query)
        : [],
    [bookmarksDocument, query]
  )

  if (!open || !anchorRect) return null

  const width = Math.min(380, window.innerWidth - 16)
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, anchorRect.right - width))
  const top = anchorRect.bottom + 6
  const maxHeight = Math.max(280, Math.min(520, window.innerHeight - top - 12))

  const leaveCurrentFolder = (): void => {
    if (!bookmarksDocument) return
    const parent = folderPath?.[folderPath.length - 2]
    setCurrentFolderId(parent?.id ?? bookmarksDocument.root.id)
  }

  const handleShortcut = async (link: BrowserBookmarkLink): Promise<void> => {
    await addShortcut({ url: link.url, title: link.title, favicon: link.favicon })
  }

  const handleRemove = async (): Promise<void> => {
    if (!deleteTarget) return
    const removed = await removeNode(deleteTarget.id)
    if (removed) {
      if (currentFolderId === deleteTarget.id) leaveCurrentFolder()
      setDeleteTarget(null)
    }
  }

  const renameNodeId = prompt?.mode === 'rename' ? prompt.nodeId ?? null : null
  const promptInitial = renameNodeId && bookmarksDocument
    ? (() => {
        const found = (() => {
          const visit = (folder: BrowserBookmarkFolder): BrowserBookmarkNode | null => {
            for (const child of folder.children) {
              if (child.id === renameNodeId) return child
              if (child.kind === 'folder') {
                const nested = visit(child)
                if (nested) return nested
              }
            }
            return null
          }
          return visit(bookmarksDocument.root)
        })()
        return found?.title ?? ''
      })()
    : ''

  const submitPrompt = async (values: { title: string; url: string }): Promise<boolean> => {
    if (!prompt) return false
    if (prompt.mode === 'folder') {
      const result = await createFolder({
        title: values.title,
        parentId: prompt.parentId ?? currentFolderId
      })
      if (!result?.changedId) return false
      setCurrentFolderId(result.changedId)
      setPrompt(null)
      return true
    }
    if (prompt.mode === 'rename' && prompt.nodeId) {
      const result = await renameNode({ id: prompt.nodeId, title: values.title })
      if (!result) return false
      setPrompt(null)
      return true
    }
    const result = await addShortcut({ title: values.title, url: values.url })
    if (!result) return false
    setPrompt(null)
    return true
  }

  return createPortal(
    <>
      <div
        data-browser-bookmark-panel=""
        style={{ top, left, width, maxHeight }}
        className="browser-bookmark-panel liquid-glass-menu fixed z-popover flex flex-col overflow-hidden rounded-xl shadow-2xl context-menu-animate context-menu-origin-top-right"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex h-11 shrink-0 items-center gap-2 border-b border-black/5 px-3 dark:border-white/10">
          <div className="flex items-center rounded-lg bg-black/[0.04] p-0.5 dark:bg-white/[0.06]">
            <button
              type="button"
              onClick={() => changePage('bookmarks')}
              className={`h-6 rounded-md px-2.5 text-caption font-medium transition-colors ${
                page === 'bookmarks'
                  ? 'bg-white text-text-primary shadow-sm dark:bg-white/10'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              书签
            </button>
            <button
              type="button"
              onClick={() => changePage('history')}
              className={`h-6 rounded-md px-2.5 text-caption font-medium transition-colors ${
                page === 'history'
                  ? 'bg-white text-text-primary shadow-sm dark:bg-white/10'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              历史
            </button>
          </div>
          <div className="ml-auto flex items-center">
            {page === 'bookmarks' && (
              <>
                <button
                  type="button"
                  onClick={() => setImportOpen(true)}
                  title="导入浏览器书签"
                  className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
                >
                  <AppIcon name="upload" size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => setPrompt({ mode: 'folder', parentId: currentFolderId })}
                  title="新建文件夹"
                  className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
                >
                  <AppIcon name="create_new_folder" size={15} />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              title="关闭"
              className="flex h-7 w-7 items-center justify-center rounded-md text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10"
            >
              <AppIcon name="close" size={16} />
            </button>
          </div>
        </div>

        {page === 'bookmarks' && (
          <div className="shrink-0 px-3 pb-2 pt-2.5">
            <SearchInput value={query} onChange={setQuery} placeholder="搜索书签" />
          </div>
        )}

        {page === 'bookmarks' && !query.trim() && (
          <div className="no-scrollbar flex shrink-0 items-center gap-0.5 overflow-x-auto px-3 pb-2 text-caption">
            {(folderPath ?? (bookmarksDocument ? [bookmarksDocument.root] : [])).map((folder, index) => (
              <div key={folder.id} className="flex shrink-0 items-center gap-0.5">
                {index > 0 && <AppIcon name="chevron_right" size={12} className="text-gray-300" />}
                <button
                  type="button"
                  onClick={() => setCurrentFolderId(folder.id)}
                  className={`max-w-32 truncate rounded px-1 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 ${
                    folder.id === currentFolderId
                      ? 'font-medium text-text-primary'
                      : 'text-text-secondary'
                  }`}
                >
                  {folder.title}
                </button>
              </div>
            ))}
          </div>
        )}

        {page === 'bookmarks' && (
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {!bookmarksDocument && (
            <div className="flex items-center justify-center gap-2 py-8 text-body text-text-secondary">
              <AppIcon name="progress_activity" size={16} className="animate-spin" />
              正在读取书签
            </div>
          )}

          {bookmarksDocument && query.trim() && (
            <>
              {searchResults.length === 0 && (
                <div className="px-2 py-7 text-center text-body text-text-secondary">没有匹配的书签</div>
              )}
              {searchResults.map(({ link, folderPath: path }) => (
                <LinkRow
                  key={link.id}
                  link={link}
                  highlighted={link.id === highlightId}
                  pathLabel={pathLabelForSearch(path)}
                  onOpen={(disposition) => {
                    onClose()
                    onNavigate(link.url, disposition)
                  }}
                  onPin={() => void handleShortcut(link)}
                  onRename={() => setPrompt({ mode: 'rename', nodeId: link.id })}
                  onDelete={() =>
                    setDeleteTarget({ id: link.id, title: link.title, count: 0 })
                  }
                />
              ))}
            </>
          )}

          {bookmarksDocument && !query.trim() && currentFolder && (
            <>
              {sortedFolderChildren(currentFolder).length === 0 && (
                <div className="px-2 py-7 text-center text-body text-text-secondary">空文件夹</div>
              )}
              {sortedFolderChildren(currentFolder).map((node) =>
                node.kind === 'folder' ? (
                  <FolderRow
                    key={node.id}
                    folder={node}
                    onEnter={() => setCurrentFolderId(node.id)}
                    onRename={() => setPrompt({ mode: 'rename', nodeId: node.id })}
                    onDelete={() =>
                      setDeleteTarget({
                        id: node.id,
                        title: node.title,
                        count: countBookmarkLinks(node.children)
                      })
                    }
                  />
                ) : (
                  <LinkRow
                    key={node.id}
                    link={node}
                    highlighted={node.id === highlightId}
                    onOpen={(disposition) => {
                      onClose()
                      onNavigate(node.url, disposition)
                    }}
                    onPin={() => void handleShortcut(node)}
                    onRename={() => setPrompt({ mode: 'rename', nodeId: node.id })}
                    onDelete={() =>
                      setDeleteTarget({ id: node.id, title: node.title, count: 0 })
                    }
                  />
                )
              )}
            </>
          )}

          {error && (
            <div className="mx-1 mt-2 flex items-start gap-2 rounded-lg bg-rose-500/10 px-2.5 py-2 text-caption text-rose-600 dark:text-rose-300">
              <span className="min-w-0 flex-1">{error}</span>
              <button type="button" onClick={clearError} title="关闭">
                <AppIcon name="close" size={12} />
              </button>
            </div>
          )}
        </div>
        )}

        {page === 'history' && (
          <BrowserHistoryPanel
            onNavigate={(url, disposition) => {
              onClose()
              onNavigate(url, disposition)
            }}
          />
        )}
      </div>

      <BookmarkTextDialog
        open={Boolean(prompt)}
        mode={prompt?.mode ?? 'folder'}
        initialTitle={promptInitial}
        error={prompt ? error : null}
        onSubmit={submitPrompt}
        onClose={() => {
          setPrompt(null)
          clearError()
        }}
      />

      <BrowserBookmarkImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
      />

      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        title={deleteTarget?.count ? '删除文件夹' : '删除书签'}
        message={
          deleteTarget
            ? deleteTarget.count > 0
              ? `删除“${deleteTarget.title}”及其中 ${deleteTarget.count} 条书签？`
              : `删除“${deleteTarget.title}”？`
            : ''
        }
        confirmText="删除"
        onConfirm={handleRemove}
        onCancel={() => setDeleteTarget(null)}
      />
    </>,
    document.body
  )
}

function pathLabelForSearch(path: BrowserBookmarkFolder[] | undefined): string {
  if (!path || path.length === 0) return ''
  return path
    .slice(1)
    .map((folder) => folder.title)
    .join(' / ')
}
