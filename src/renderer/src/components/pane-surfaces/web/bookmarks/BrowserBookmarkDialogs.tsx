import { useEffect, useState } from 'react'
import type { BrowserBookmarkSource } from '../../../../../../shared/types/browserBookmarks'
import { useBrowserBookmarksStore } from '../../../../store/browserBookmarksStore'
import { AppIcon } from '../../../icons/AppIcon'
import Modal, { ModalFooter, ModalHeader } from '../../../ui/Modal'
import { Button, WORKBENCH_INPUT_CLASS } from '../../../ui/FormControls'
import { formatBookmarkDate } from './bookmarkUtils'

export type BookmarkTextDialogMode = 'folder' | 'rename' | 'shortcut'

interface BookmarkTextDialogProps {
  open: boolean
  mode: BookmarkTextDialogMode
  initialTitle?: string
  initialUrl?: string
  error?: string | null
  onSubmit: (values: { title: string; url: string }) => Promise<boolean> | boolean
  onClose: () => void
}

const TEXT_DIALOG_TITLE: Record<BookmarkTextDialogMode, string> = {
  folder: '新建文件夹',
  rename: '重命名',
  shortcut: '添加常用访问'
}

const TEXT_DIALOG_ICON: Record<BookmarkTextDialogMode, string> = {
  folder: 'create_new_folder',
  rename: 'edit',
  shortcut: 'push_pin'
}

export function BookmarkTextDialog({
  open,
  mode,
  initialTitle = '',
  initialUrl = '',
  error,
  onSubmit,
  onClose
}: BookmarkTextDialogProps): JSX.Element {
  const [title, setTitle] = useState(initialTitle)
  const [url, setUrl] = useState(initialUrl)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setTitle(initialTitle)
    setUrl(initialUrl)
    setBusy(false)
  }, [open, initialTitle, initialUrl])

  const submit = async (): Promise<void> => {
    if (busy) return
    if (mode !== 'shortcut' && !title.trim()) return
    if (mode === 'shortcut' && !url.trim()) return
    setBusy(true)
    try {
      if (await onSubmit({ title: title.trim(), url: url.trim() })) onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} size="sm" closeOnBackdrop={!busy} closeOnEscape={!busy}>
      <ModalHeader
        title={TEXT_DIALOG_TITLE[mode]}
        icon={TEXT_DIALOG_ICON[mode]}
        onClose={onClose}
      />
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <div className="space-y-3 p-4">
          <input
            type="text"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={mode === 'shortcut' ? '名称（可选）' : '名称'}
            aria-label={mode === 'shortcut' ? '常用访问名称' : '书签名称'}
            autoFocus={mode !== 'shortcut'}
            className={`w-full ${WORKBENCH_INPUT_CLASS}`}
          />
          {mode === 'shortcut' && (
            <input
              type="text"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://example.com"
              aria-label="网址"
              spellCheck={false}
              autoFocus
              className={`w-full ${WORKBENCH_INPUT_CLASS}`}
            />
          )}
          {error && <p className="text-caption text-rose-500 dark:text-rose-300">{error}</p>}
        </div>
        <ModalFooter className="justify-end">
          <Button variant="secondary" size="sm" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={
              busy ||
              (mode === 'shortcut' ? !url.trim() : !title.trim())
            }
          >
            确定
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  )
}

interface BrowserBookmarkImportDialogProps {
  open: boolean
  onClose: () => void
}

function SourceRow({ source }: { source: BrowserBookmarkSource }): JSX.Element {
  const importingKey = useBrowserBookmarksStore((state) => state.importingKey)
  const importSource = useBrowserBookmarksStore((state) => state.importSource)
  const [status, setStatus] = useState<string | null>(null)
  const importing = importingKey === source.sourceId

  const handleImport = async (): Promise<void> => {
    const result = await importSource(source.sourceId)
    if (!result) return
    const skipped = result.skipped > 0 ? `，跳过 ${result.skipped} 条` : ''
    setStatus(`${result.replaced ? '已更新' : '已导入'} ${result.imported} 条${skipped}`)
  }

  return (
    <div className="flex items-center gap-3 rounded-xl border border-black/[0.06] bg-white/60 px-3 py-2.5 dark:border-white/10 dark:bg-white/5">
      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-fill/10 text-primary">
        <AppIcon name="public" size={16} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-body font-medium text-text-primary">
          {source.browserLabel} · {source.profileName}
        </div>
        <div className="truncate text-caption text-text-secondary">
          {source.count} 条 · {formatBookmarkDate(source.modifiedAt)}
          {status ? ` · ${status}` : ''}
        </div>
      </div>
      <Button
        variant={status ? 'secondary' : 'primary'}
        size="sm"
        onClick={() => void handleImport()}
        disabled={Boolean(importingKey)}
      >
        {importing ? '导入中' : status ? '重新导入' : '导入'}
      </Button>
    </div>
  )
}

export function BrowserBookmarkImportDialog({
  open,
  onClose
}: BrowserBookmarkImportDialogProps): JSX.Element {
  const sources = useBrowserBookmarksStore((state) => state.sources)
  const sourcesLoading = useBrowserBookmarksStore((state) => state.sourcesLoading)
  const importingKey = useBrowserBookmarksStore((state) => state.importingKey)
  const error = useBrowserBookmarksStore((state) => state.error)
  const discoverSources = useBrowserBookmarksStore((state) => state.discoverSources)
  const importHtml = useBrowserBookmarksStore((state) => state.importHtml)
  const clearError = useBrowserBookmarksStore((state) => state.clearError)
  const [htmlStatus, setHtmlStatus] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setHtmlStatus(null)
    clearError()
    void discoverSources()
  }, [open, clearError, discoverSources])

  const handleImportHtml = async (): Promise<void> => {
    const result = await importHtml()
    if (!result) return
    const skipped = result.skipped > 0 ? `，跳过 ${result.skipped} 条` : ''
    setHtmlStatus(`已导入 ${result.imported} 条${skipped}`)
  }

  return (
    <Modal open={open} onClose={onClose} size="md">
      <ModalHeader
        title="导入书签"
        subtitle="Chrome / Edge / HTML"
        icon="upload"
        onClose={onClose}
      />
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {sourcesLoading && sources.length === 0 && (
          <div className="flex items-center justify-center gap-2 py-8 text-body text-text-secondary">
            <AppIcon name="progress_activity" size={16} className="animate-spin" />
            正在检测浏览器书签
          </div>
        )}
        {!sourcesLoading && sources.length === 0 && (
          <div className="rounded-xl border border-dashed border-black/10 px-4 py-6 text-center text-body text-text-secondary dark:border-white/10">
            未检测到 Chrome 或 Edge 书签
          </div>
        )}
        {sources.map((source) => (
          <SourceRow key={source.sourceId} source={source} />
        ))}
        {htmlStatus && <p className="text-caption text-emerald-600 dark:text-emerald-400">{htmlStatus}</p>}
        {error && <p className="text-caption text-rose-500 dark:text-rose-300">{error}</p>}
      </div>
      <ModalFooter className="justify-between">
        <button
          type="button"
          onClick={() => void discoverSources()}
          disabled={sourcesLoading || Boolean(importingKey)}
          title="重新检测"
          className="flex h-8 w-8 items-center justify-center rounded-full text-text-secondary hover:bg-black/5 hover:text-text-primary disabled:opacity-40 dark:hover:bg-white/10"
        >
          <AppIcon name="sync" size={16} className={sourcesLoading ? 'animate-spin' : ''} />
        </button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void handleImportHtml()}
          disabled={Boolean(importingKey)}
        >
          <AppIcon name="folder_open" size={15} />
          HTML 文件
        </Button>
      </ModalFooter>
    </Modal>
  )
}
