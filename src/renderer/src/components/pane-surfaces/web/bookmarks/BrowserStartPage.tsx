import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  BrowserBookmarkLink,
  BrowserBookmarkShortcut
} from '../../../../../../shared/types/browserBookmarks'
import { useBrowserBookmarksStore } from '../../../../store/browserBookmarksStore'
import ConfirmModal from '../../../ConfirmModal'
import { AppIcon } from '../../../icons/AppIcon'
import {
  DEFAULT_WEB_SEARCH_ENGINE,
  WEB_SEARCH_ENGINES
} from '../webTabUtils'
import {
  BookmarkTextDialog,
  BrowserBookmarkImportDialog
} from './BrowserBookmarkDialogs'
import {
  type BookmarkGroup,
  collectBookmarkGroups,
  findShortcutByUrl
} from './bookmarkUtils'
import { FaviconImage } from './FaviconImage'
import OmniboxDropdown from '../OmniboxDropdown'
import { useOmniboxController } from '../useOmniboxController'
import { normalizeWebInput } from '../webTabUtils'
import type { WebTabStoreBinding } from '../webTabStoreContext'
import bingLogo from '../../../../assets/logos/bing.ico'
import googleLogo from '../../../../assets/logos/google.ico'

const SEARCH_ENGINE_LOGOS: Record<string, string> = {
  bing: bingLogo,
  google: googleLogo
}

export interface BrowserStartPageProps {
  compact?: boolean
  onNavigate: (raw: string) => void
  onOpen: (url: string, newTab: boolean) => void
  /** 宿主面板绑定（P0-2 联想的已打开标签候选与新开标签通道） */
  binding: WebTabStoreBinding
  /** 搜索引擎偏好（用户级全局偏好，由宿主注入；缺省回落默认引擎） */
  searchEngine?: string
  /** 切换搜索引擎偏好（宿主注入） */
  onSearchEngineChange?: (engine: string) => void
}

type BookmarkContextTarget =
  | {
      kind: 'bookmark'
      link: BrowserBookmarkLink
      pinned: boolean
      x: number
      y: number
    }
  | {
      kind: 'shortcut'
      shortcut: BrowserBookmarkShortcut
      x: number
      y: number
    }

type BookmarkTextDialogState =
  | { mode: 'shortcut' }
  | { mode: 'rename'; link: BrowserBookmarkLink }
  | null

function BookmarkIconContextMenu({
  target,
  onClose,
  onOpen,
  onPin,
  onRename,
  onDelete,
  onRemoveShortcut
}: {
  target: BookmarkContextTarget
  onClose: () => void
  onOpen: (newTab: boolean) => void
  onPin: () => void
  onRename: () => void
  onDelete: () => void
  onRemoveShortcut: () => void
}): JSX.Element {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const width = 192
  const height = target.kind === 'bookmark' ? 230 : 126
  const left = Math.max(8, Math.min(target.x, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(target.y, window.innerHeight - height - 8))

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('scroll', onClose, true)
    window.addEventListener('resize', onClose)
    window.addEventListener('blur', onClose)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('scroll', onClose, true)
      window.removeEventListener('resize', onClose)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  const itemClass =
    'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-fg-primary transition-colors hover:bg-surface-hover disabled:cursor-default disabled:opacity-45'

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      style={{ left, top }}
      className="fixed z-popover w-48 select-none rounded-xl liquid-glass-menu p-1.5 text-label context-menu-animate"
      onContextMenu={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className={itemClass}
        onClick={() => {
          onClose()
          onOpen(false)
        }}
      >
        <AppIcon name="link" size={15} className="shrink-0 text-fg-muted" />
        <span className="flex-1">在当前页打开</span>
      </button>
      <button
        type="button"
        className={itemClass}
        onClick={() => {
          onClose()
          onOpen(true)
        }}
      >
        <AppIcon name="open_in_new" size={15} className="shrink-0 text-fg-muted" />
        <span className="flex-1">在新标签页打开</span>
      </button>
      <div className="my-1 h-px bg-surface-hover" />

      {target.kind === 'bookmark' ? (
        <>
          <button
            type="button"
            disabled={target.pinned}
            className={itemClass}
            onClick={() => {
              onClose()
              onPin()
            }}
          >
            <AppIcon name="push_pin" size={15} className="shrink-0 text-fg-muted" />
            <span className="flex-1">
              {target.pinned ? '已在常用访问中' : '固定到常用访问'}
            </span>
          </button>
          <button
            type="button"
            className={itemClass}
            onClick={() => {
              onClose()
              onRename()
            }}
          >
            <AppIcon name="edit" size={15} className="shrink-0 text-fg-muted" />
            <span className="flex-1">重命名</span>
          </button>
          <div className="my-1 h-px bg-surface-hover" />
          <button
            type="button"
            className={`${itemClass} text-danger hover:bg-danger/10`}
            onClick={() => {
              onClose()
              onDelete()
            }}
          >
            <AppIcon name="delete" size={15} className="shrink-0" />
            <span className="flex-1">删除书签</span>
          </button>
        </>
      ) : (
        <button
          type="button"
          className={`${itemClass} text-danger hover:bg-danger/10`}
          onClick={() => {
            onClose()
            onRemoveShortcut()
          }}
        >
          <AppIcon name="close" size={15} className="shrink-0" />
          <span className="flex-1">从常用访问移除</span>
        </button>
      )}
    </div>,
    document.body
  )
}

function SearchEngineSwitch({
  compact,
  engine,
  onSelect
}: {
  compact: boolean
  engine: string
  onSelect: (engine: string) => void
}): JSX.Element {

  return (
    <div className="flex items-center justify-center gap-1.5">
      {Object.entries(WEB_SEARCH_ENGINES).map(([key, meta]) => {
        const selected = engine === key
        return (
          <button
            key={key}
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onSelect(key)}
            className={`flex items-center rounded-full font-medium transition-colors ${
              compact
                ? 'h-6 gap-1.5 pl-1.5 pr-2.5 text-caption'
                : 'h-8 gap-2 pl-2 pr-3.5 text-label'
            } ${
              selected
                ? 'bg-primary-fill/10 text-primary'
                : 'text-fg-muted hover:bg-surface-subtle hover:text-fg-secondary'
            }`}
          >
            {SEARCH_ENGINE_LOGOS[key] && (
              <img
                src={SEARCH_ENGINE_LOGOS[key]}
                alt=""
                className={`${compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} shrink-0 rounded-sm object-contain`}
                draggable={false}
              />
            )}
            {meta.label}
          </button>
        )
      })}
    </div>
  )
}

function StartPageFaviconBadge({
  url,
  favicon,
  title,
  compact
}: {
  url: string
  favicon?: string
  title: string
  compact: boolean
}): JSX.Element {
  return (
    <span
      className={`flex items-center justify-center rounded-full border border-border-subtle bg-surface-elevated shadow-sm ring-1 ring-border-subtle transition-all group-hover:-translate-y-0.5 group-hover:bg-surface-solid group-hover:shadow-md group-focus-within:ring-2 group-focus-within:ring-primary/40 ${
        compact ? 'h-9 w-9' : 'h-10 w-10'
      }`}
    >
      <FaviconImage
        url={url}
        favicon={favicon}
        title={title}
        className={`rounded-lg bg-transparent p-0 text-fg-primary ${
          compact ? 'h-5 w-5' : 'h-6 w-6'
        }`}
      />
    </span>
  )
}

function ShortcutTile({
  shortcut,
  compact,
  onOpen,
  onRemove,
  onContextMenu
}: {
  shortcut: BrowserBookmarkShortcut
  compact: boolean
  onOpen: (newTab: boolean) => void
  onRemove: () => void
  onContextMenu: (x: number, y: number) => void
}): JSX.Element {
  return (
    <div
      className={`group relative flex flex-col items-center ${compact ? 'w-16' : 'w-20'}`}
      onContextMenu={(event) => {
        event.preventDefault()
        onContextMenu(event.clientX, event.clientY)
      }}
    >
      <button
        type="button"
        onClick={(event) => onOpen(event.ctrlKey || event.metaKey)}
        title={shortcut.url}
        className={`flex flex-col items-center gap-1.5 focus-visible:outline-none ${
          compact ? 'w-16' : 'w-20'
        }`}
      >
        <StartPageFaviconBadge
          url={shortcut.url}
          favicon={shortcut.favicon}
          title={shortcut.title}
          compact={compact}
        />
        <span
          className={`block truncate text-center text-label text-fg-secondary transition-colors group-hover:text-fg-primary ${
            compact ? 'w-16' : 'w-20'
          }`}
        >
          {shortcut.title}
        </span>
      </button>
      <button
        type="button"
        onClick={onRemove}
        title="从常用访问中移除"
        className={`absolute top-0 flex h-5 w-5 items-center justify-center rounded-full border border-border-subtle bg-surface-solid text-fg-muted opacity-0 shadow-sm transition-opacity hover:text-danger group-hover:opacity-100 group-focus-within:opacity-100 ${
          compact ? 'right-0' : 'right-2'
        }`}
      >
        <AppIcon name="close" size={12} />
      </button>
    </div>
  )
}

function AddShortcutTile({
  compact,
  onClick
}: {
  compact: boolean
  onClick: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`group flex flex-col items-center gap-1.5 text-fg-muted transition-colors hover:text-primary focus-visible:outline-none ${
        compact ? 'w-16' : 'w-20'
      }`}
    >
      <span
        className={`flex items-center justify-center rounded-full border border-dashed border-border-strong bg-surface-subtle transition-colors group-hover:border-primary/40 group-hover:bg-surface-panel group-focus-visible:ring-2 group-focus-visible:ring-primary/30 ${
          compact ? 'h-9 w-9' : 'h-10 w-10'
        }`}
      >
        <AppIcon name="add" size={compact ? 15 : 16} />
      </span>
      <span className="text-label">添加</span>
    </button>
  )
}

function BookmarkGroupCard({
  group,
  compact,
  onOpen,
  onContextMenu
}: {
  group: BookmarkGroup
  compact: boolean
  onOpen: (url: string, newTab: boolean) => void
  onContextMenu: (link: BrowserBookmarkLink, pinned: boolean, x: number, y: number) => void
}): JSX.Element {
  const shortcuts = useBrowserBookmarksStore((state) => state.document?.shortcuts ?? [])
  const addShortcut = useBrowserBookmarksStore((state) => state.addShortcut)
  const [collapsed, setCollapsed] = useState(true)
  const [expanded, setExpanded] = useState(false)
  const visibleLinks = expanded ? group.links : group.links.slice(0, 6)
  const pathLabel = group.path.slice(1, -1).join(' / ')

  return (
    <section className="border-b border-border-subtle pb-5 last:border-0 last:pb-0">
      <button
        type="button"
        onClick={() => setCollapsed((value) => !value)}
        className="flex w-full items-center gap-2 px-0.5 py-1.5 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium text-fg-primary">
            {group.title}
          </span>
          {pathLabel && (
            <span className="block truncate text-caption text-fg-muted">{pathLabel}</span>
          )}
        </span>
        <span className="text-caption tabular-nums text-fg-muted">{group.links.length}</span>
        <AppIcon
          name={collapsed ? 'chevron_right' : 'expand_more'}
          size={14}
          className="text-fg-muted"
        />
      </button>

      {!collapsed && (
        <div className="mt-2 flex flex-wrap items-start gap-x-2.5 gap-y-4 px-0.5">
          {visibleLinks.map((link) => (
            <BookmarkLinkRow
              key={link.id}
              link={link}
              compact={compact}
              pinned={Boolean(findShortcutByUrl(shortcuts, link.url))}
              onOpen={onOpen}
              onContextMenu={(x, y) =>
                onContextMenu(
                  link,
                  Boolean(findShortcutByUrl(shortcuts, link.url)),
                  x,
                  y
                )
              }
              onPin={() =>
                void addShortcut({
                  url: link.url,
                  title: link.title,
                  favicon: link.favicon
                })
              }
            />
          ))}
        </div>
      )}
      {!collapsed && group.links.length > 6 && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="mt-1 w-full rounded-lg py-1 text-caption text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-primary"
        >
          {expanded ? '收起' : `显示更多 ${group.links.length - 6} 条`}
        </button>
      )}
    </section>
  )
}

function BookmarkLinkRow({
  link,
  compact,
  pinned,
  onOpen,
  onPin,
  onContextMenu
}: {
  link: BrowserBookmarkLink
  compact: boolean
  pinned: boolean
  onOpen: (url: string, newTab: boolean) => void
  onPin: () => void
  onContextMenu: (x: number, y: number) => void
}): JSX.Element {
  return (
    <div
      className={`group relative flex flex-col items-center ${compact ? 'w-16' : 'w-20'}`}
      onContextMenu={(event) => {
        event.preventDefault()
        onContextMenu(event.clientX, event.clientY)
      }}
    >
      <button
        type="button"
        onClick={(event) => onOpen(link.url, event.ctrlKey || event.metaKey)}
        title={link.url}
        className={`flex flex-col items-center gap-1.5 focus-visible:outline-none ${
          compact ? 'w-16' : 'w-20'
        }`}
      >
        <StartPageFaviconBadge
          url={link.url}
          favicon={link.favicon}
          title={link.title}
          compact={compact}
        />
        <span
          className={`block truncate text-center text-label text-fg-secondary transition-colors group-hover:text-fg-primary ${
            compact ? 'w-16' : 'w-20'
          }`}
        >
          {link.title}
        </span>
      </button>
      <button
        type="button"
        onClick={onPin}
        disabled={pinned}
        title={pinned ? '已在常用访问中' : '添加到常用访问'}
        className={`absolute top-0 flex h-5 w-5 items-center justify-center rounded-full border border-border-subtle bg-surface-solid shadow-sm transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${
          pinned
            ? 'text-primary opacity-0'
            : 'text-fg-muted opacity-0 hover:text-fg-primary'
        } ${compact ? 'right-0' : 'right-2'}`}
      >
        <AppIcon name="push_pin" size={12} />
      </button>
    </div>
  )
}

export function BrowserStartPage({
  compact = false,
  onNavigate,
  onOpen,
  binding,
  searchEngine,
  onSearchEngineChange
}: BrowserStartPageProps): JSX.Element {
  const document = useBrowserBookmarksStore((state) => state.document)
  const loading = useBrowserBookmarksStore((state) => state.loading)
  const error = useBrowserBookmarksStore((state) => state.error)
  const clearError = useBrowserBookmarksStore((state) => state.clearError)
  const init = useBrowserBookmarksStore((state) => state.init)
  const addShortcut = useBrowserBookmarksStore((state) => state.addShortcut)
  const removeShortcut = useBrowserBookmarksStore((state) => state.removeShortcut)
  const renameNode = useBrowserBookmarksStore((state) => state.renameNode)
  const removeNode = useBrowserBookmarksStore((state) => state.removeNode)
  const [showAllShortcuts, setShowAllShortcuts] = useState(false)
  const [showAllGroups, setShowAllGroups] = useState(false)
  const [textDialog, setTextDialog] = useState<BookmarkTextDialogState>(null)
  const [contextMenu, setContextMenu] = useState<BookmarkContextTarget | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<BrowserBookmarkLink | null>(null)
  const [importOpen, setImportOpen] = useState(false)

  useEffect(() => {
    void init()
  }, [init])

  // 搜索框联想（P0-2）：与地址栏同一 Omnibox 组件与交互状态机。
  // 起始页语境下「当前标签」永远是这个起始页标签，Enter 即就地导航；
  // Alt+Enter/中键经 binding 新开（normalize 与地址栏同一入口）。
  const searchPillRef = useRef<HTMLDivElement | null>(null)
  const omnibox = useOmniboxController({
    binding,
    navigateCurrent: (raw) => onNavigate(raw),
    openNewTab: (raw, background) => {
      const target = normalizeWebInput(raw, searchEngine)
      if (!target) return
      binding.actions.webAddTab(target, 'user', { activate: !background })
    },
    baselineText: () => '',
    // 起始页搜索框是常驻草稿：切搜索引擎按钮会抢焦点，失焦不能清空已输入内容
    resetOnBlur: false
  })

  const groups = useMemo(
    () => (document ? collectBookmarkGroups(document.root) : []),
    [document]
  )
  const shortcuts = document?.shortcuts ?? []
  const visibleShortcuts = showAllShortcuts ? shortcuts : shortcuts.slice(0, 8)
  const visibleGroups = showAllGroups ? groups : groups.slice(0, 4)

  return (
    <div className="absolute inset-0 z-10 overflow-y-auto web-start-bg">
      <div
        className={`flex min-h-full flex-col items-center ${
          compact ? 'px-4 pb-6 pt-[10vh]' : 'px-6 pb-12 pt-[10vh]'
        }`}
      >
        <div className={`w-full ${compact ? 'max-w-lg' : 'max-w-3xl'}`}>
          <SearchEngineSwitch
            compact={compact}
            engine={searchEngine || DEFAULT_WEB_SEARCH_ENGINE}
            onSelect={(engine) => onSearchEngineChange?.(engine)}
          />

          <div
            ref={searchPillRef}
            className={`mt-2.5 flex items-center rounded-full border border-border-subtle bg-surface-input transition-all focus-within:border-primary/70 focus-within:bg-surface-solid focus-within:ring-4 focus-within:ring-primary/15 ${
              compact
                ? 'h-10 gap-2 border-border-subtle px-4'
                : 'h-14 gap-3 border-border-subtle px-6 shadow-float'
            }`}
          >
            <AppIcon
              name="search"
              size={compact ? 16 : 20}
              className="shrink-0 text-fg-muted"
            />
            <input
              ref={omnibox.inputRef}
              type="text"
              placeholder="输入网址或搜索"
              spellCheck={false}
              {...omnibox.inputProps}
              className={`min-w-0 flex-1 bg-transparent text-fg-primary focus:outline-none ${
                compact ? 'text-body' : 'text-body-lg'
              }`}
            />
          </div>
          {omnibox.dropdown && searchPillRef.current && (
            <OmniboxDropdown state={omnibox.dropdown} anchorRect={searchPillRef.current.getBoundingClientRect()} />
          )}

          <section className={compact ? 'mt-6' : 'mt-9'}>
            <div className="flex flex-wrap items-start justify-center gap-x-2.5 gap-y-5">
              {visibleShortcuts.map((shortcut) => (
                <ShortcutTile
                  key={shortcut.id}
                  shortcut={shortcut}
                  compact={compact}
                  onOpen={(newTab) => onOpen(shortcut.url, newTab)}
                  onRemove={() => void removeShortcut(shortcut.id)}
                  onContextMenu={(x, y) =>
                    setContextMenu({ kind: 'shortcut', shortcut, x, y })
                  }
                />
              ))}
              <AddShortcutTile
                compact={compact}
                onClick={() => {
                  clearError()
                  setTextDialog({ mode: 'shortcut' })
                }}
              />
            </div>
            {shortcuts.length > 8 && (
              <button
                type="button"
                onClick={() => setShowAllShortcuts((value) => !value)}
                className="mt-2 w-full rounded-lg py-1 text-caption text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
              >
                {showAllShortcuts ? '收起' : `显示全部 ${shortcuts.length} 个`}
              </button>
            )}
          </section>

          <section className={compact ? 'mt-6' : 'mt-9'}>
            <div className="mb-2.5 px-0.5">
              <h2 className="text-label font-semibold text-fg-secondary">书签</h2>
            </div>

            {loading && !document && (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-border-subtle bg-surface-subtle py-8 text-body text-fg-muted">
                <AppIcon name="progress_activity" size={16} className="animate-spin" />
                正在读取书签
              </div>
            )}

            {document && groups.length === 0 && (
              <button
                type="button"
                onClick={() => setImportOpen(true)}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border-subtle bg-surface-subtle px-4 py-8 text-body text-fg-muted transition-colors hover:border-primary/30 hover:bg-surface-hover hover:text-primary"
              >
                <AppIcon name="upload" size={16} />
                从 Chrome 或 Edge 导入书签
              </button>
            )}

            {visibleGroups.length > 0 && (
              <div className="space-y-5">
                {visibleGroups.map((group) => (
                  <BookmarkGroupCard
                    key={group.id}
                    group={group}
                    compact={compact}
                    onOpen={onOpen}
                    onContextMenu={(link, pinned, x, y) =>
                      setContextMenu({ kind: 'bookmark', link, pinned, x, y })
                    }
                  />
                ))}
              </div>
            )}

            {groups.length > 4 && (
              <button
                type="button"
                onClick={() => setShowAllGroups((value) => !value)}
                className="mt-2 w-full rounded-lg py-1 text-caption text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
              >
                {showAllGroups ? '收起' : `显示全部 ${groups.length} 个文件夹`}
              </button>
            )}
          </section>

          {error && (
            <div className="mt-3 flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-caption text-danger">
              <span className="min-w-0 flex-1">{error}</span>
              <button type="button" onClick={clearError} title="关闭">
                <AppIcon name="close" size={12} />
              </button>
            </div>
          )}
        </div>
      </div>

      <BookmarkTextDialog
        open={Boolean(textDialog)}
        mode={textDialog?.mode ?? 'shortcut'}
        initialTitle={textDialog?.mode === 'rename' ? textDialog.link.title : ''}
        error={textDialog ? error : null}
        onSubmit={async ({ title, url }) => {
          if (!textDialog) return false
          const result =
            textDialog.mode === 'rename'
              ? await renameNode({ id: textDialog.link.id, title })
              : await addShortcut({ title, url })
          return Boolean(result)
        }}
        onClose={() => {
          setTextDialog(null)
          clearError()
        }}
      />
      <BrowserBookmarkImportDialog open={importOpen} onClose={() => setImportOpen(false)} />
      {contextMenu && (
        <BookmarkIconContextMenu
          target={contextMenu}
          onClose={() => setContextMenu(null)}
          onOpen={(newTab) => {
            const url =
              contextMenu.kind === 'bookmark' ? contextMenu.link.url : contextMenu.shortcut.url
            onOpen(url, newTab)
          }}
          onPin={() => {
            if (contextMenu.kind !== 'bookmark') return
            void addShortcut({
              url: contextMenu.link.url,
              title: contextMenu.link.title,
              favicon: contextMenu.link.favicon
            })
          }}
          onRename={() => {
            if (contextMenu.kind !== 'bookmark') return
            clearError()
            setTextDialog({ mode: 'rename', link: contextMenu.link })
          }}
          onDelete={() => {
            if (contextMenu.kind !== 'bookmark') return
            setDeleteTarget(contextMenu.link)
          }}
          onRemoveShortcut={() => {
            if (contextMenu.kind !== 'shortcut') return
            void removeShortcut(contextMenu.shortcut.id)
          }}
        />
      )}
      <ConfirmModal
        isOpen={Boolean(deleteTarget)}
        title="删除书签"
        message={deleteTarget ? `删除“${deleteTarget.title}”？` : ''}
        confirmText="删除"
        onConfirm={async () => {
          if (!deleteTarget) return
          const result = await removeNode(deleteTarget.id)
          if (result) setDeleteTarget(null)
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  )
}
