import { useCallback, useEffect, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import Modal from './ui/Modal'
import { AppIcon } from './icons/AppIcon'
import logo from '../assets/logo.png'
import {
  closeUpdateModal,
  getUpdateModalTrigger,
  installUpdateAction,
  openDmgUpdateAction,
  revealDmgUpdateAction,
  startUpdateAction,
  updatePercent,
  useUpdateModalOpen,
  useUpdateState,
  checkForUpdateAction
} from '../hooks/useUpdateState'
import type { UpdatePhase, UpdateState } from '../../../shared/types/update'

const RELEASES_URL = 'https://github.com/max-doo/MultiChat-desk/releases'

const primaryActionClass =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-primary-fill px-4 text-label font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50'
const secondaryActionClass =
  'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3 text-label font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:bg-white/5'
const linkActionClass =
  'inline-flex items-center gap-1 text-label text-text-secondary transition-colors hover:text-primary'

function isAllowedGitHubUrl(value: string): boolean {
  try {
    const url = new URL(value)
    if (url.origin !== 'https://github.com') return false
    if (url.username || url.password) return false
    return (
      url.pathname === '/max-doo/MultiChat-desk' ||
      url.pathname.startsWith('/max-doo/MultiChat-desk/')
    )
  } catch {
    return false
  }
}

function releaseUrlFor(state: UpdateState): string {
  const url = state.candidate?.releaseUrl
  return url && isAllowedGitHubUrl(url) ? url : RELEASES_URL
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatPublishedAt(value: string | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

function platformLabel(state: UpdateState): string {
  switch (state.candidate?.target) {
    case 'win-x64':
      return 'Windows x64'
    case 'mac-arm64':
      return 'macOS Apple 芯片'
    case 'mac-x64':
      return 'macOS Intel'
    default:
      return window.api.platform === 'darwin' ? 'macOS' : 'Windows x64'
  }
}

function phaseAnnouncement(phase: UpdatePhase): string {
  switch (phase) {
    case 'available':
      return '有新版本可用'
    case 'downloading':
      return '正在下载更新'
    case 'verifying':
      return '正在校验更新包'
    case 'readyToInstall':
      return '更新包已就绪，等待安装'
    case 'preparingQuit':
      return '正在准备退出'
    case 'installing':
      return '正在启动安装程序'
    case 'openingDmg':
      return '正在打开 DMG'
    case 'dmgReady':
      return 'DMG 已下载'
    case 'error':
      return '更新失败'
    case 'unavailable':
      return '当前无法获取可用更新'
    case 'upToDate':
      return '当前已是最新版本'
    case 'checking':
      return '正在检查更新'
    default:
      return '更新状态已更新'
  }
}

const MARKDOWN_COMPONENTS: Components = {
  a({ href, children }) {
    if (href && isAllowedGitHubUrl(href)) {
      return (
        <button
          type="button"
          onClick={() => { void window.api.openExternal(href).catch(() => undefined) }}
          className="inline cursor-pointer break-words text-left font-medium text-primary underline decoration-primary/35 underline-offset-2 transition-colors hover:text-primary/80"
        >
          {children}
        </button>
      )
    }
    return <span className="break-words text-text-secondary">{children}</span>
  },
  img() {
    return null
  },
  p({ children }) {
    return <p className="mb-3 break-words text-body leading-relaxed text-text-primary last:mb-0">{children}</p>
  },
  h1({ children }) {
    return <h1 className="mb-2 mt-5 break-words text-title font-semibold text-text-primary first:mt-0">{children}</h1>
  },
  h2({ children }) {
    return <h2 className="mb-2 mt-5 break-words text-body-lg font-semibold text-text-primary first:mt-0">{children}</h2>
  },
  h3({ children }) {
    return <h3 className="mb-1.5 mt-4 break-words text-body font-semibold text-text-primary first:mt-0">{children}</h3>
  },
  ul({ children }) {
    return <ul className="mb-3 list-disc space-y-1 pl-5 text-body text-text-primary">{children}</ul>
  },
  ol({ children }) {
    return <ol className="mb-3 list-decimal space-y-1 pl-5 text-body text-text-primary">{children}</ol>
  },
  li({ children }) {
    return <li className="break-words leading-relaxed">{children}</li>
  },
  blockquote({ children }) {
    return (
      <blockquote className="my-3 border-l-2 border-primary/40 pl-3 text-text-secondary">
        {children}
      </blockquote>
    )
  },
  hr() {
    return <hr className="my-4 border-black/10 dark:border-white/10" />
  },
  table({ children }) {
    return (
      <div className="my-3 overflow-x-auto rounded-lg border border-black/10 dark:border-white/10">
        <table className="w-full border-collapse text-left text-body">{children}</table>
      </div>
    )
  },
  thead({ children }) {
    return (
      <thead className="border-b border-black/10 bg-black/[0.03] text-text-primary dark:border-white/10 dark:bg-white/[0.04]">
        {children}
      </thead>
    )
  },
  th({ children }) {
    return <th className="whitespace-nowrap px-3 py-2 text-caption font-semibold text-text-primary">{children}</th>
  },
  td({ children }) {
    return <td className="px-3 py-2 align-top text-body text-text-primary">{children}</td>
  },
  tr({ children }) {
    return <tr className="border-b border-black/5 last:border-b-0 dark:border-white/5">{children}</tr>
  },
  pre({ children }) {
    return (
      <pre className="my-3 overflow-x-auto rounded-lg border border-black/10 bg-black/[0.04] p-3 text-caption leading-relaxed text-text-primary dark:border-white/10 dark:bg-white/[0.04]">
        {children}
      </pre>
    )
  },
  code({ className, children }) {
    if (className?.startsWith('language-')) {
      return <code className={`${className} whitespace-pre font-mono`}>{children}</code>
    }
    return (
      <code className="break-words rounded bg-black/[0.06] px-1 py-0.5 font-mono text-caption text-text-primary dark:bg-white/10">
        {children}
      </code>
    )
  }
}

function progressSummary(state: UpdateState): JSX.Element {
  const percent = updatePercent(state)
  const progress = state.progress
  if (percent === null) {
    return (
      <div className="flex items-center justify-between gap-3 text-label text-text-primary">
        <span className="font-medium">下载中</span>
        {progress && progress.received > 0 && (
          <span className="tabular-nums text-caption text-text-secondary">{formatBytes(progress.received)}</span>
        )}
      </div>
    )
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3 text-label">
        <span className="font-medium text-text-primary">正在下载 {percent}%</span>
        <span className="tabular-nums text-caption text-text-secondary">
          {progress ? `${formatBytes(progress.received)} / ${formatBytes(progress.total ?? 0)}` : ''}
        </span>
      </div>
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10"
        role="progressbar"
        aria-label="下载进度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div className="h-full rounded-full bg-primary-fill transition-[width] duration-200" style={{ width: `${percent}%` }} />
      </div>
    </div>
  )
}

export default function UpdateModal(): JSX.Element | null {
  const open = useUpdateModalOpen()
  const state = useUpdateState()
  const panelRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')

  const candidate = state.candidate
  const locked = state.phase === 'installing'

  const handleClose = useCallback((): void => {
    if (locked) return
    setActionError(null)
    closeUpdateModal()
  }, [locked])

  useEffect(() => {
    if (open && (state.phase === 'preparingQuit' || state.phase === 'installing')) {
      closeUpdateModal()
    }
  }, [open, state.phase])

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }, [candidate?.id])

  useEffect(() => {
    setAnnouncement(phaseAnnouncement(state.phase))
  }, [state.phase])

  useEffect(() => {
    if (!open) return
    const panel = panelRef.current
    if (!panel) return
    panel.tabIndex = -1
    const trigger = getUpdateModalTrigger()
    const getFocusable = (): HTMLElement[] =>
      Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => element.getAttribute('aria-hidden') !== 'true' && element.offsetParent !== null)
    const firstFocusable = getFocusable()[0]
    if (firstFocusable) firstFocusable.focus({ preventScroll: true })
    else panel.focus({ preventScroll: true })

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return
      const focusable = getFocusable()
      if (focusable.length === 0) {
        event.preventDefault()
        panel.focus({ preventScroll: true })
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      if (!panel.contains(active)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus({ preventScroll: true })
        return
      }
      if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus({ preventScroll: true })
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
      if (trigger && document.contains(trigger)) trigger.focus({ preventScroll: true })
    }
  }, [open])

  if (!open) return null

  const metaParts = [
    `当前版本 v${state.currentVersion || '—'}`,
    formatPublishedAt(candidate?.publishedAt),
    platformLabel(state),
    candidate?.size ? formatBytes(candidate.size) : null,
    candidate?.stale ? '缓存说明已过期' : null
  ].filter((part): part is string => Boolean(part))

  const title = candidate
    ? `MultiDeck v${candidate.version}`
    : state.phase === 'checking'
      ? '正在检查更新'
      : state.phase === 'upToDate'
        ? '当前已是最新版本'
        : 'MultiDeck 更新'

  const handleStart = async (): Promise<void> => {
    if (!candidate) return
    setActionError(null)
    const response = await startUpdateAction(candidate.id)
    if (response.success) {
      if (window.api.platform === 'darwin') closeUpdateModal()
      return
    }
    if (response.error) setActionError(response.error)
  }

  const handleInstall = async (): Promise<void> => {
    if (!candidate) return
    setActionError(null)
    const response = await installUpdateAction(candidate.id)
    if (!response.success && response.error) setActionError(response.error)
  }

  const handleOpenDmg = async (): Promise<void> => {
    if (!candidate) return
    setActionError(null)
    const response = await openDmgUpdateAction(candidate.id)
    if (!response.success && response.error) setActionError(response.error)
  }

  const handleRevealDmg = async (): Promise<void> => {
    if (!candidate) return
    setActionError(null)
    const response = await revealDmgUpdateAction(candidate.id)
    if (!response.success && response.error) setActionError(response.error)
  }

  const handleCheck = async (): Promise<void> => {
    setActionError(null)
    const response = await checkForUpdateAction()
    if (!response.success && response.error) setActionError(response.error)
  }

  const closeButton = (
    <button
      type="button"
      onClick={handleClose}
      disabled={locked}
      aria-label="关闭"
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-black/5 hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-white/10"
    >
      <AppIcon name="close" size={20} />
    </button>
  )

  const releaseLink = state.phase !== 'installing' && (
    <button
      type="button"
      onClick={() => { void window.api.openExternal(releaseUrlFor(state)).catch(() => undefined) }}
      className={linkActionClass}
    >
      <span>GitHub Release</span>
      <AppIcon name="open_in_new" size={12} />
    </button>
  )

  const isMac = state.candidate?.target?.startsWith('mac') || window.api.platform === 'darwin'
  const problemReason = actionError ?? state.problem?.reason

  let detail: JSX.Element
  let actions: JSX.Element | null

  if (state.phase === 'available' && candidate) {
    detail = (
      <p className="text-label leading-relaxed text-text-secondary">
        {isMac ? '下载完成后将打开 DMG，请手动替换应用。' : '先下载并校验安装包，安装时间由你决定。'}
      </p>
    )
    actions = (
      <>
        <button type="button" onClick={handleClose} className={secondaryActionClass}>稍后</button>
        <button type="button" onClick={() => { void handleStart() }} className={primaryActionClass}>
          <AppIcon name="download" size={14} />
          <span>下载更新</span>
        </button>
      </>
    )
  } else if (state.phase === 'downloading') {
    detail = (
      <div className="space-y-2">
        {progressSummary(state)}
        <p className="text-caption text-text-secondary">
          {isMac
            ? '下载完成后将打开 DMG，请手动替换应用。'
            : '下载完成后由你选择何时安装。'}
        </p>
      </div>
    )
    actions = (
      <>
        <button type="button" onClick={handleClose} className={primaryActionClass}>后台下载</button>
      </>
    )
  } else if (state.phase === 'verifying') {
    detail = (
      <div className="space-y-2">
        <p className="text-label font-medium text-text-primary">正在校验更新包…</p>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
          <div className="h-full w-full rounded-full bg-primary-fill" />
        </div>
      </div>
    )
    actions = (
      <>
        <button type="button" onClick={handleClose} className={primaryActionClass}>后台校验</button>
      </>
    )
  } else if (state.phase === 'readyToInstall') {
    detail = (
      <div className="space-y-1.5">
        <p className="text-label font-medium text-text-primary">更新已下载并校验，重启后安装。</p>
        {problemReason && <p className="text-label leading-relaxed text-amber-700 dark:text-amber-300">{problemReason}</p>}
      </div>
    )
    actions = (
      <>
        <button type="button" onClick={handleClose} className={secondaryActionClass}>稍后安装</button>
        <button type="button" onClick={() => { void handleInstall() }} className={primaryActionClass}>
          <AppIcon name="refresh" size={14} />
          <span>立即重启</span>
        </button>
      </>
    )
  } else if (state.phase === 'preparingQuit') {
    detail = <p className="text-label text-text-secondary">正在准备退出…</p>
    actions = null
  } else if (state.phase === 'installing') {
    detail = <p className="text-label text-text-secondary">正在启动 MultiDeck 安装程序…</p>
    actions = (
      <button type="button" disabled className={primaryActionClass}>安装中…</button>
    )
  } else if (state.phase === 'openingDmg') {
    detail = <p className="text-label text-text-secondary">正在打开 DMG…</p>
    actions = (
      <button type="button" disabled className={primaryActionClass}>打开中…</button>
    )
  } else if (state.phase === 'dmgReady') {
    detail = (
      <div className="space-y-1.5">
        <p className="text-label leading-relaxed text-text-primary">
          DMG 已下载。打开 DMG 后，请退出 MultiDeck，将新版拖入「应用程序」并替换旧版。
        </p>
        {problemReason && <p className="text-label leading-relaxed text-amber-700 dark:text-amber-300">{problemReason}</p>}
      </div>
    )
    actions = (
      <>
        {candidate && (
          <>
            <button type="button" onClick={() => { void handleRevealDmg() }} className={secondaryActionClass}>
              在访达中显示
            </button>
            <button type="button" onClick={() => { void handleOpenDmg() }} className={primaryActionClass}>
              <AppIcon name="refresh" size={14} />
              <span>打开 DMG</span>
            </button>
          </>
        )}
        <button type="button" onClick={handleClose} className={secondaryActionClass}>关闭</button>
      </>
    )
  } else if (state.phase === 'error') {
    const retryable =
      state.problem?.code === 'DOWNLOAD_FAILED' ||
      state.problem?.code === 'NO_SPACE' ||
      state.problem?.code === 'HASH_MISMATCH'
    const checkRetryLabel =
      state.problem?.code === 'RATE_LIMITED' || state.problem?.code === 'CHECK_FAILED'
        ? '重试'
        : '重新检查'
    detail = (
      <div className="space-y-1.5">
        <p className="text-label font-medium text-red-600 dark:text-red-400">更新未完成</p>
        <p className="text-label leading-relaxed text-text-secondary">{problemReason ?? '请稍后重试。'}</p>
      </div>
    )
    actions = (
      <>
        <button type="button" onClick={handleClose} className={secondaryActionClass}>关闭</button>
        {retryable && candidate ? (
          <button type="button" onClick={() => { void handleStart() }} className={primaryActionClass}>重试</button>
        ) : (
          <button type="button" onClick={() => { void handleCheck() }} className={primaryActionClass}>
            <AppIcon name="refresh" size={14} />
            <span>{checkRetryLabel}</span>
          </button>
        )}
      </>
    )
  } else if (state.phase === 'unavailable') {
    detail = (
      <div className="space-y-1.5">
        <p className="text-label leading-relaxed text-text-secondary">
          {problemReason ?? '当前无法获取可用更新。'}
        </p>
      </div>
    )
    actions = (
      <>
        <button type="button" onClick={handleClose} className={secondaryActionClass}>关闭</button>
        <button type="button" onClick={() => { void handleCheck() }} className={primaryActionClass}>
          <AppIcon name="refresh" size={14} />
          <span>重试</span>
        </button>
      </>
    )
  } else if (state.phase === 'upToDate') {
    detail = <p className="text-label text-text-secondary">当前已是最新版本。</p>
    actions = <button type="button" onClick={handleClose} className={primaryActionClass}>关闭</button>
  } else if (state.phase === 'checking') {
    detail = <p className="text-label text-text-secondary">正在检查更新…</p>
    actions = <button type="button" onClick={handleClose} className={secondaryActionClass}>关闭</button>
  } else {
    detail = <p className="text-label text-text-secondary">{problemReason ?? '当前没有可用的更新。'}</p>
    actions = (
      <>
        <button type="button" onClick={handleClose} className={secondaryActionClass}>关闭</button>
        <button type="button" onClick={() => { void handleCheck() }} className={primaryActionClass}>
          <AppIcon name="refresh" size={14} />
          <span>检查更新</span>
        </button>
      </>
    )
  }

  return (
    <Modal
      open={open}
      onClose={handleClose}
      size="lg"
      variant="glass"
      backdrop="dim"
      maxHeight="85vh"
      closeOnBackdrop={!locked}
      closeOnEscape={!locked}
      panelRef={panelRef}
      ariaLabelledBy="update-modal-title"
      ariaDescribedBy="update-modal-detail"
    >
      <div role="status" aria-live="polite" className="sr-only">{announcement}</div>
      <header className="flex shrink-0 items-center gap-3 border-b border-black/5 px-5 py-4 dark:border-white/10">
        <img src={logo} alt="" className="h-9 w-9 shrink-0 object-contain" />
        <div className="min-w-0 flex-1">
          <h2 id="update-modal-title" className="truncate text-title font-semibold text-text-primary">{title}</h2>
          <p className="mt-0.5 truncate text-caption text-text-secondary">{metaParts.join(' · ')}</p>
        </div>
        {closeButton}
      </header>

      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {candidate?.name && (
          <p className="mb-3 text-label font-medium text-text-secondary">{candidate.name}</p>
        )}
        {candidate?.body ? (
          <div className="break-words">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              skipHtml
              components={MARKDOWN_COMPONENTS}
            >
              {candidate.body}
            </ReactMarkdown>
          </div>
        ) : (
          <p className="text-body text-text-secondary">
            {candidate
              ? '此版本未填写发布说明'
              : state.phase === 'checking'
                ? '正在检查更新…'
                : state.phase === 'upToDate'
                  ? '当前已是最新版本。'
                  : '当前没有可展示的版本说明。'}
          </p>
        )}
      </div>

      <div
        id="update-modal-detail"
        className="shrink-0 border-t border-black/5 px-5 py-3 dark:border-white/10"
      >
        {detail}
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-black/5 px-5 py-4 dark:border-white/10">
        <div>{releaseLink}</div>
        <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>
      </footer>
    </Modal>
  )
}
