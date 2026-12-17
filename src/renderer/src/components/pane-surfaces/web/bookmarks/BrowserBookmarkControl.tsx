import { useEffect, useMemo, useRef, useState } from 'react'
import { useBrowserBookmarksStore } from '../../../../store/browserBookmarksStore'
import { AppIcon } from '../../../icons/AppIcon'
import { BrowserBookmarkPanel, type BrowserLibraryPage } from './BrowserBookmarkPanel'
import {
  bookmarkHost,
  findLinkByUrl,
  isBookmarkableUrl
} from './bookmarkUtils'

export interface BrowserBookmarkControlProps {
  url?: string
  title?: string
  favicon?: string | null
  onNavigate: (url: string, disposition: 'current' | 'new-tab') => void
  /** 动作导出通道：地址栏注册表把星标动作暴露给 Ctrl+D 命令（挂载时回调，卸载时回传 null） */
  expose?: (api: { triggerStar: () => void } | null) => void
}

let lastLibraryPage: BrowserLibraryPage = 'bookmarks'

export function BrowserBookmarkControl({
  url,
  title,
  favicon,
  onNavigate,
  expose
}: BrowserBookmarkControlProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const bookmarkDocument = useBrowserBookmarksStore((state) => state.document)
  const loading = useBrowserBookmarksStore((state) => state.loading)
  const init = useBrowserBookmarksStore((state) => state.init)
  const addLink = useBrowserBookmarksStore((state) => state.addLink)
  const removeNode = useBrowserBookmarksStore((state) => state.removeNode)
  const [panelOpen, setPanelOpen] = useState(false)
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null)
  const [initialFolderId, setInitialFolderId] = useState<string | null>(null)
  const [highlightId, setHighlightId] = useState<string | null>(null)
  const [initialPage, setInitialPage] = useState<BrowserLibraryPage>(lastLibraryPage)
  const [starBusy, setStarBusy] = useState(false)

  useEffect(() => {
    void init()
  }, [init])

  const bookmarked = useMemo(
    () => (bookmarkDocument && url ? findLinkByUrl(bookmarkDocument.root, url) : null),
    [bookmarkDocument, url]
  )

  const openPanel = (
    folderId: string | null,
    linkId: string | null = null,
    page: BrowserLibraryPage = lastLibraryPage
  ): void => {
    setInitialFolderId(folderId)
    setHighlightId(linkId)
    setInitialPage(page)
    setAnchorRect(rootRef.current?.getBoundingClientRect() ?? null)
    setPanelOpen(true)
  }

  useEffect(() => {
    if (!panelOpen) return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Element | null
      if (!target) return
      if (rootRef.current?.contains(target)) return
      if (target.closest('[data-browser-bookmark-panel]')) return
      if (target.closest('[role="dialog"]')) return
      setPanelOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (window.document.querySelector('[role="dialog"]')) return
      setPanelOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [panelOpen])

  const handleStar = async (): Promise<void> => {
    if (!isBookmarkableUrl(url) || starBusy) return
    if (bookmarked) {
      setStarBusy(true)
      try {
        const result = await removeNode(bookmarked.link.id)
        if (!result) openPanel(bookmarked.folder.id, bookmarked.link.id, 'bookmarks')
      } finally {
        setStarBusy(false)
      }
      return
    }
    setStarBusy(true)
    try {
      const result = await addLink({
        url,
        title: title?.trim() || bookmarkHost(url),
        favicon: favicon ?? undefined
      })
      if (!result) openPanel(null, null, 'bookmarks')
    } finally {
      setStarBusy(false)
    }
  }

  const canBookmark = isBookmarkableUrl(url)
  const starDisabled = !canBookmark || starBusy || (loading && !bookmarkDocument)

  // Ctrl+D 命令通道：星标动作经 expose 上抛给地址栏注册表。
  // 稳定注册一次，经 ref 读最新 handleStar——避免每次渲染注销/重注册的噪音。
  const handleStarRef = useRef(handleStar)
  handleStarRef.current = handleStar
  useEffect(() => {
    if (!expose) return
    expose({
      triggerStar: () => {
        void handleStarRef.current()
      }
    })
    return () => expose(null)
  }, [expose])

  return (
    <>
      <div
        ref={rootRef}
        className="flex h-7 shrink-0 overflow-hidden rounded-md border border-black/[0.06] bg-white dark:border-white/10 dark:bg-white/[0.04]"
      >
        <button
          type="button"
          onClick={() => void handleStar()}
          disabled={starDisabled}
          title={
            canBookmark
              ? bookmarked
                ? '取消收藏'
                : '收藏当前页'
              : '当前页面不可收藏'
          }
          className={`flex w-6 items-center justify-center transition-colors ${
            bookmarked
              ? 'text-primary hover:bg-primary-fill/10'
              : canBookmark
                ? 'text-text-secondary hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10'
                : 'cursor-not-allowed text-gray-300 dark:text-gray-600'
          }`}
        >
          <AppIcon
            name={starBusy ? 'progress_activity' : 'star'}
            size={15}
            fill={bookmarked ? 'currentColor' : 'none'}
            className={starBusy ? 'animate-spin' : ''}
          />
        </button>
        <div className="my-1.5 w-px bg-black/[0.06] dark:bg-white/10" />
        <button
          type="button"
          onClick={() => openPanel(null)}
          title="打开书签与历史"
          className={`flex w-5 items-center justify-center text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary dark:hover:bg-white/10 ${
            panelOpen ? 'bg-black/5 text-text-primary dark:bg-white/10' : ''
          }`}
        >
          <AppIcon name="expand_more" size={14} />
        </button>
      </div>

      <BrowserBookmarkPanel
        open={panelOpen}
        anchorRect={anchorRect}
        initialFolderId={initialFolderId}
        highlightId={highlightId}
        initialPage={initialPage}
        onPageChange={(page) => {
          lastLibraryPage = page
        }}
        onClose={() => setPanelOpen(false)}
        onNavigate={onNavigate}
      />
    </>
  )
}
