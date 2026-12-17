// 浏览器面板下载按钮与双态分离浮层（方案 A）
//
// - 工具栏按钮：进行中展示进度环与并发数量角标；完成瞬间切换绿色对勾 + 柔和脉冲光环，
//   并在点开列表前保留未读完成/失败圆点提示。
// - 自动反馈态（toast）：下载触发、秒下完成、慢速完成或失败时自动弹出紧凑反馈卡（无遮罩），
//   仅展示本次活跃/刚结束的最近 1~3 条；4.5 秒后自动收起，悬停暂停，连点续期。
// - 手动列表态（manual）：点击按钮展开完整历史记录，挂全屏透明捕获层点击外部关闭，
//   支持进度条、单条移除、清除已结束记录及「打开下载文件夹」。
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { BrowserDownloadItem } from '../../../../../shared/types/browserDownloads'
import { AppIcon } from '../../icons/AppIcon'
import {
  subscribeDownloadTransitions,
  useBrowserDownloadsState
} from './browserDownloadsStore'

const TOAST_AUTO_CLOSE_MS = 4500
const BUTTON_FLASH_MS = 1800
const ROW_ERROR_MS = 3000
const RECENT_COMPLETED_MS = 15_000
const DUPLICATE_WINDOW_MS = 60_000
const MAX_TOAST_ITEMS = 3

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

function middleTruncate(text: string, max: number): string {
  if (text.length <= max) return text
  const head = Math.ceil((max - 1) / 2)
  const tail = Math.floor((max - 1) / 2)
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`
}

function iconNameForFile(fileName: string): string {
  const ext = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase() : ''
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif'].includes(ext)) return 'image'
  if (ext === 'pdf') return 'picture_as_pdf'
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return 'folder_output'
  if (['mp4', 'mkv', 'mov', 'webm', 'avi'].includes(ext)) return 'play_arrow'
  if (['mp3', 'flac', 'wav', 'm4a', 'ogg'].includes(ext)) return 'slideshow'
  if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv'].includes(ext)) return 'description'
  return 'draft'
}

function stripAutoRenameSuffix(fileName: string): string {
  const dotIdx = fileName.lastIndexOf('.')
  const ext = dotIdx > 0 ? fileName.slice(dotIdx) : ''
  const stem = ext ? fileName.slice(0, dotIdx) : fileName
  return `${stem.replace(/ \(\d+\)$/, '')}${ext}`
}

/** 判别短时（60s 内）同名/同链重复下载，便于用户立即识别自动编号副本 */
export function isRecentDuplicateDownload(
  item: BrowserDownloadItem,
  items: BrowserDownloadItem[]
): boolean {
  if (!item.autoRenamed) return false
  const baseName = stripAutoRenameSuffix(item.fileName).toLowerCase()
  return items.some(
    (other) =>
      other.id !== item.id &&
      Math.abs(item.startedAt - other.startedAt) <= DUPLICATE_WINDOW_MS &&
      ((Boolean(item.url) && other.url === item.url) ||
        stripAutoRenameSuffix(other.fileName).toLowerCase() === baseName)
  )
}

function progressPercent(item: BrowserDownloadItem): number | null {
  if (item.state !== 'progressing' || item.totalBytes <= 0) return null
  return Math.min(100, Math.round((item.receivedBytes / item.totalBytes) * 100))
}

function statusText(item: BrowserDownloadItem): string {
  if (item.state === 'progressing') {
    const pct = progressPercent(item)
    if (item.totalBytes > 0 && pct !== null) {
      return `${pct}% · ${formatBytes(item.receivedBytes)} / ${formatBytes(item.totalBytes)}`
    }
    return formatBytes(item.receivedBytes) ? `下载中 · ${formatBytes(item.receivedBytes)}` : '正在准备下载…'
  }
  if (item.state === 'completed') {
    const size = formatBytes(item.totalBytes > 0 ? item.totalBytes : item.receivedBytes)
    return size ? `已完成 · ${size}` : '已完成'
  }
  if (item.state === 'cancelled') return '已取消'
  return '下载失败'
}

function toastSummaryLabel(toastItems: BrowserDownloadItem[]): string {
  if (toastItems.some((item) => item.state === 'progressing')) return '正在下载'
  if (toastItems[0]?.state === 'interrupted') return '下载失败'
  if (toastItems[0]?.state === 'cancelled') return '已取消'
  return '下载完成'
}

interface DownloadItemRowProps {
  item: BrowserDownloadItem
  compact: boolean
  isDuplicate: boolean
  isRecentCompleted: boolean
  errorText?: string
  onOpen: (item: BrowserDownloadItem) => void
  onAction: (
    event: React.MouseEvent,
    item: BrowserDownloadItem,
    action: 'show' | 'cancel' | 'retry' | 'remove'
  ) => void
}

function DownloadItemRow({
  item,
  compact,
  isDuplicate,
  isRecentCompleted,
  errorText,
  onOpen,
  onAction
}: DownloadItemRowProps): JSX.Element {
  const pct = progressPercent(item)
  const iconBoxClass =
    item.state === 'progressing'
      ? 'bg-primary-fill/10 text-primary'
      : item.state === 'interrupted'
        ? 'bg-red-500/10 text-red-600 dark:text-red-400'
        : isRecentCompleted
          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
          : 'bg-black/[0.04] dark:bg-white/[0.07] text-neutral-500 dark:text-neutral-400'

  const primaryActionVisibility = compact
    ? 'opacity-100'
    : item.state === 'progressing' || item.state === 'interrupted' || isRecentCompleted
      ? 'opacity-75 group-hover:opacity-100'
      : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'

  return (
    <div
      onClick={() => onOpen(item)}
      className={`group flex items-center gap-2.5 px-3 py-2 transition-colors ${
        !compact && isRecentCompleted ? 'bg-emerald-500/[0.05] dark:bg-emerald-500/[0.08]' : ''
      } ${
        item.state === 'completed'
          ? 'cursor-pointer hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
          : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.04]'
      }`}
    >
      <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${iconBoxClass}`}>
        <AppIcon name={iconNameForFile(item.fileName)} size={16} />
      </div>

      <div className="flex-1 min-w-0">
        <div
          title={item.fileName}
          className="text-body text-neutral-800 dark:text-neutral-100 whitespace-nowrap overflow-hidden"
        >
          {middleTruncate(item.fileName, compact ? 28 : 30)}
        </div>

        {item.state === 'progressing' && (
          <div className="mt-1 mb-1 h-1 w-full rounded-full bg-black/[0.07] dark:bg-white/10 overflow-hidden">
            {pct !== null ? (
              <div
                className="h-full rounded-full bg-primary-fill transition-[width] duration-200"
                style={{ width: `${Math.max(pct, 4)}%` }}
              />
            ) : (
              <div className="h-full rounded-full bg-primary-fill download-indeterminate-bar" />
            )}
          </div>
        )}

        <div className="flex items-center gap-1.5 min-w-0">
          {item.state === 'completed' && (
            <AppIcon
              name="check_circle"
              size={12}
              className="shrink-0 text-emerald-500 dark:text-emerald-400"
            />
          )}
          {item.state === 'interrupted' && (
            <AppIcon name="error" size={12} className="shrink-0 text-red-500 dark:text-red-400" />
          )}
          <span
            className={`text-caption truncate tabular-nums ${
              item.state === 'interrupted'
                ? 'text-red-500 dark:text-red-400'
                : 'text-neutral-500 dark:text-neutral-400'
            }`}
          >
            {statusText(item)}
          </span>
          {isDuplicate && (
            <span className="shrink-0 rounded-full px-1.5 py-0.5 text-tiny font-semibold bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300 leading-none">
              重复下载 · 已编号
            </span>
          )}
        </div>

        {errorText && (
          <div className="mt-0.5 text-caption text-red-500 dark:text-red-400 truncate">
            {errorText}
          </div>
        )}
      </div>

      <div className="shrink-0 flex items-center gap-0.5">
        <div className={`flex items-center transition-opacity ${primaryActionVisibility}`}>
          {item.state === 'completed' && (
            <button
              type="button"
              title="在文件夹中显示"
              onClick={(event) => onAction(event, item, 'show')}
              className="w-6 h-6 rounded-md flex items-center justify-center text-neutral-500 hover:text-neutral-800 hover:bg-black/5 dark:text-neutral-400 dark:hover:text-neutral-100 dark:hover:bg-white/10 transition-colors"
            >
              <AppIcon name="folder_open" size={15} />
            </button>
          )}
          {item.state === 'progressing' && (
            <button
              type="button"
              title="取消"
              onClick={(event) => onAction(event, item, 'cancel')}
              className="w-6 h-6 rounded-md flex items-center justify-center text-neutral-500 hover:text-neutral-800 hover:bg-black/5 dark:text-neutral-400 dark:hover:text-neutral-100 dark:hover:bg-white/10 transition-colors"
            >
              <AppIcon name="close" size={15} />
            </button>
          )}
          {(item.state === 'interrupted' || item.state === 'cancelled') && (
            <button
              type="button"
              title="重试"
              onClick={(event) => onAction(event, item, 'retry')}
              className="w-6 h-6 rounded-md flex items-center justify-center text-neutral-500 hover:text-neutral-800 hover:bg-black/5 dark:text-neutral-400 dark:hover:text-neutral-100 dark:hover:bg-white/10 transition-colors"
            >
              <AppIcon name="restart_alt" size={15} />
            </button>
          )}
        </div>

        {!compact && item.state !== 'progressing' && (
          <button
            type="button"
            title="从列表中移除"
            onClick={(event) => onAction(event, item, 'remove')}
            className="w-6 h-6 rounded-md flex items-center justify-center text-neutral-400 hover:text-neutral-700 hover:bg-black/5 dark:text-neutral-500 dark:hover:text-neutral-200 dark:hover:bg-white/10 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
          >
            <AppIcon name="close" size={14} />
          </button>
        )}
      </div>
    </div>
  )
}

export interface BrowserDownloadsButtonProps {
  /** 宿主 wcId 归属判定：只有发起下载的浏览器界面才自动展开气泡 */
  ownsWcId: (wcId: number) => boolean
  /** 宿主当前是否在屏可见：隐藏保活状态下抑制自动弹出并收起浮层 */
  surfaceVisible?: boolean
}

function BrowserDownloadsButtonInner({
  ownsWcId,
  surfaceVisible = true
}: BrowserDownloadsButtonProps): JSX.Element | null {
  const { items, everHadDownloads } = useBrowserDownloadsState()
  const [mode, setMode] = useState<'closed' | 'toast' | 'manual'>('closed')
  const [toastIds, setToastIds] = useState<string[]>([])
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null)
  const [buttonFlash, setButtonFlash] = useState<'completed' | 'failed' | null>(null)
  const [flashKey, setFlashKey] = useState(0)
  const [unreadIndicator, setUnreadIndicator] = useState<'completed' | 'failed' | null>(null)
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})

  const btnRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const autoCloseTimerRef = useRef<number | null>(null)
  const flashTimerRef = useRef<number | null>(null)
  const rowErrorTimersRef = useRef<Map<string, number>>(new Map())

  const ownsWcIdRef = useRef(ownsWcId)
  ownsWcIdRef.current = ownsWcId
  const surfaceVisibleRef = useRef(surfaceVisible)
  surfaceVisibleRef.current = surfaceVisible
  const modeRef = useRef(mode)
  modeRef.current = mode

  // 总体进度（进行中下载的 received/total 汇总）；未知大小的下载不参与分子分母
  const progressing = useMemo(
    () => items.filter((item) => item.state === 'progressing'),
    [items]
  )
  let overallProgress: number | null = null
  if (progressing.length > 0) {
    const total = progressing.reduce((sum, item) => sum + Math.max(item.totalBytes, 0), 0)
    const received = progressing.reduce((sum, item) => sum + item.receivedBytes, 0)
    overallProgress = total > 0 ? Math.min(received / total, 1) : null
  }

  const clearAutoCloseTimer = useCallback((): void => {
    if (autoCloseTimerRef.current !== null) {
      window.clearTimeout(autoCloseTimerRef.current)
      autoCloseTimerRef.current = null
    }
  }, [])

  const startAutoCloseTimer = useCallback((): void => {
    clearAutoCloseTimer()
    autoCloseTimerRef.current = window.setTimeout(() => {
      autoCloseTimerRef.current = null
      if (modeRef.current === 'toast') setMode('closed')
    }, TOAST_AUTO_CLOSE_MS)
  }, [clearAutoCloseTimer])

  const triggerButtonFlash = useCallback((kind: 'completed' | 'failed'): void => {
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current)
      flashTimerRef.current = null
    }
    setButtonFlash(kind)
    setFlashKey((k) => k + 1)
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null
      setButtonFlash(null)
    }, BUTTON_FLASH_MS)
  }, [])

  const setRowError = useCallback((id: string, message: string): void => {
    const prevTimer = rowErrorTimersRef.current.get(id)
    if (prevTimer !== undefined) window.clearTimeout(prevTimer)
    setRowErrors((prev) => ({ ...prev, [id]: message }))
    const timer = window.setTimeout(() => {
      rowErrorTimersRef.current.delete(id)
      setRowErrors((prev) => {
        if (!(id in prev)) return prev
        const next = { ...prev }
        delete next[id]
        return next
      })
    }, ROW_ERROR_MS)
    rowErrorTimersRef.current.set(id, timer)
  }, [])

  // 订阅状态跃迁事件（开始 / 秒下完成 / 慢下完成 / 失败）
  useEffect(() => {
    return subscribeDownloadTransitions((event) => {
      if (!ownsWcIdRef.current(event.item.wcId) || !surfaceVisibleRef.current) return

      setToastIds((prev) => [event.item.id, ...prev.filter((id) => id !== event.item.id)].slice(0, MAX_TOAST_ITEMS))

      if (modeRef.current !== 'manual') {
        setMode('toast')
        startAutoCloseTimer()
      }

      if (event.kind === 'completed' || event.kind === 'instant-completed') {
        triggerButtonFlash('completed')
        if (modeRef.current !== 'manual') setUnreadIndicator('completed')
      } else if (event.kind === 'failed') {
        triggerButtonFlash('failed')
        if (modeRef.current !== 'manual') setUnreadIndicator('failed')
      }
    })
  }, [startAutoCloseTimer, triggerButtonFlash])

  // 清理所有定时器
  useEffect(() => {
    const errorTimers = rowErrorTimersRef.current
    return () => {
      clearAutoCloseTimer()
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current)
        flashTimerRef.current = null
      }
      for (const timer of errorTimers.values()) window.clearTimeout(timer)
      errorTimers.clear()
    }
  }, [clearAutoCloseTimer])

  // 隐藏宿主或列表清空时立即收起
  useEffect(() => {
    if ((!everHadDownloads || !surfaceVisible) && mode !== 'closed') {
      clearAutoCloseTimer()
      setMode('closed')
    }
    if (!everHadDownloads) {
      setToastIds([])
      setUnreadIndicator(null)
      setButtonFlash(null)
    }
  }, [everHadDownloads, surfaceVisible, mode, clearAutoCloseTimer])

  // 当 items 变化时裁剪不存在的 toastIds；toast 态若全部条目已被移除则收起
  useEffect(() => {
    if (toastIds.length === 0) return
    const alive = new Set(items.map((item) => item.id))
    const filtered = toastIds.filter((id) => alive.has(id))
    if (filtered.length !== toastIds.length) {
      setToastIds(filtered)
      if (filtered.length === 0 && mode === 'toast') {
        clearAutoCloseTimer()
        setMode('closed')
      }
    }
  }, [items, toastIds, mode, clearAutoCloseTimer])

  // 布局阶段同步测量按钮锚点：解决首次下载同帧挂载时 ref 为 null 漏弹，及隐藏面板弹到左上角
  useLayoutEffect(() => {
    if (mode === 'closed' || !everHadDownloads || !surfaceVisible) {
      setAnchorRect(null)
      return
    }
    const measure = (): void => {
      const rect = btnRef.current?.getBoundingClientRect() ?? null
      if (rect && rect.width > 0 && rect.height > 0) {
        setAnchorRect(rect)
      } else {
        setAnchorRect(null)
      }
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [mode, everHadDownloads, surfaceVisible])

  // Esc 关闭（手动/自动通用）
  useEffect(() => {
    if (mode === 'closed') return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        clearAutoCloseTimer()
        setMode('closed')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode, clearAutoCloseTimer])

  const openManual = useCallback((): void => {
    clearAutoCloseTimer()
    setUnreadIndicator(null)
    setButtonFlash(null)
    setMode((prev) => (prev === 'manual' ? 'closed' : 'manual'))
  }, [clearAutoCloseTimer])

  const switchToManualFromToast = useCallback((): void => {
    clearAutoCloseTimer()
    setUnreadIndicator(null)
    setButtonFlash(null)
    setMode('manual')
  }, [clearAutoCloseTimer])

  const closePopover = useCallback((): void => {
    clearAutoCloseTimer()
    setMode('closed')
  }, [clearAutoCloseTimer])

  // ── 行内动作 ──
  const handleRowClick = useCallback(
    (item: BrowserDownloadItem): void => {
      if (item.state !== 'completed') return
      setUnreadIndicator(null)
      void window.api.browserDownloads
        .open(item.id)
        .then((res) => {
          if (!res?.success) setRowError(item.id, res?.error || '文件已移动或删除')
        })
        .catch(() => setRowError(item.id, '文件已移动或删除'))
    },
    [setRowError]
  )

  const handleAction = useCallback(
    (
      event: React.MouseEvent,
      item: BrowserDownloadItem,
      action: 'show' | 'cancel' | 'retry' | 'remove'
    ): void => {
      event.stopPropagation()
      const api = window.api.browserDownloads
      if (action === 'show') {
        setUnreadIndicator(null)
        void api
          .showInFolder(item.id)
          .then((res) => {
            if (!res?.success) setRowError(item.id, res?.error || '文件已移动或删除')
          })
          .catch(() => setRowError(item.id, '文件已移动或删除'))
      } else if (action === 'cancel') {
        void api.cancel(item.id).catch(() => undefined)
      } else if (action === 'retry') {
        void api.retry(item.id).catch(() => undefined)
      } else {
        void api.remove(item.id).catch(() => undefined)
      }
    },
    [setRowError]
  )

  const handleClear = useCallback((): void => {
    void window.api.browserDownloads.clear().catch(() => undefined)
  }, [])

  const handleOpenFolder = useCallback((): void => {
    void window.api.browserDownloads.openFolder().catch(() => undefined)
  }, [])

  const toastItems = useMemo(() => {
    if (toastIds.length === 0) return []
    const byId = new Map(items.map((item) => [item.id, item]))
    return toastIds
      .map((id) => byId.get(id))
      .filter((item): item is BrowserDownloadItem => Boolean(item))
  }, [items, toastIds])

  const duplicateIds = useMemo(() => {
    const set = new Set<string>()
    for (const item of items) {
      if (isRecentDuplicateDownload(item, items)) set.add(item.id)
    }
    return set
  }, [items])

  if (!everHadDownloads) return null

  const now = Date.now()
  const hasClearableItems = items.some((item) => item.state !== 'progressing')
  const popoverWidth = mode === 'toast'
    ? Math.min(320, Math.max(220, window.innerWidth - 16))
    : Math.min(336, Math.max(220, window.innerWidth - 16))

  let buttonTitle = '下载'
  if (progressing.length > 0) {
    buttonTitle =
      overallProgress !== null
        ? `正在下载 ${progressing.length} 个文件 (${Math.round(overallProgress * 100)}%)`
        : `正在下载 ${progressing.length} 个文件`
  } else if (buttonFlash === 'completed' || unreadIndicator === 'completed') {
    buttonTitle = '下载已完成，点击查看'
  } else if (buttonFlash === 'failed' || unreadIndicator === 'failed') {
    buttonTitle = '存在下载失败项，点击查看'
  }

  const buttonColorClass =
    mode !== 'closed'
      ? 'text-primary bg-primary-fill/10'
      : buttonFlash === 'completed'
        ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
        : buttonFlash === 'failed'
          ? 'text-red-500 dark:text-red-400 bg-red-500/10'
          : progressing.length > 0
            ? 'text-primary hover:bg-black/5 dark:hover:bg-white/10'
            : 'text-neutral-600 dark:text-neutral-300 hover:bg-black/5 dark:hover:bg-white/10'

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={openManual}
        title={buttonTitle}
        className={`relative w-7 h-7 rounded-md flex items-center justify-center shrink-0 transition-colors ${buttonColorClass}`}
      >
        <AppIcon
          name={buttonFlash === 'completed' && progressing.length === 0 ? 'check' : 'download'}
          size={16}
        />

        {buttonFlash === 'completed' && (
          <span
            key={flashKey}
            className="absolute inset-0 rounded-md border border-emerald-500/60 pointer-events-none download-done-pulse"
            aria-hidden="true"
          />
        )}

        {progressing.length > 0 && (
          <svg
            className="absolute inset-0 w-full h-full -rotate-90 pointer-events-none"
            viewBox="0 0 28 28"
            aria-hidden="true"
          >
            <circle
              cx="14"
              cy="14"
              r="12"
              fill="none"
              strokeWidth="2"
              className="stroke-black/10 dark:stroke-white/10"
            />
            <circle
              cx="14"
              cy="14"
              r="12"
              fill="none"
              strokeWidth="2"
              strokeLinecap="round"
              className="stroke-primary"
              strokeDasharray={
                overallProgress !== null ? `${(overallProgress * 75.4).toFixed(1)} 75.4` : '18.8 56.6'
              }
            >
              {overallProgress === null && (
                <animateTransform
                  attributeName="transform"
                  type="rotate"
                  from="0 14 14"
                  to="360 14 14"
                  dur="1s"
                  repeatCount="indefinite"
                />
              )}
            </circle>
          </svg>
        )}

        {progressing.length > 1 && (
          <span className="absolute -bottom-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-primary-fill text-white text-tiny font-semibold flex items-center justify-center leading-none pointer-events-none">
            {progressing.length > 9 ? '9+' : progressing.length}
          </span>
        )}

        {progressing.length === 0 && unreadIndicator && mode !== 'manual' && (
          <span
            className={`absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full ring-2 ring-white dark:ring-neutral-900 pointer-events-none ${
              unreadIndicator === 'failed' ? 'bg-red-500' : 'bg-emerald-500'
            }`}
            aria-hidden="true"
          />
        )}
      </button>

      {/* 手动展开的全屏透明捕获层：webview 区域点击不冒泡到宿主文档，独立捕获负责点外部关闭 */}
      {mode === 'manual' &&
        anchorRect &&
        createPortal(
          <div
            className="fixed inset-0 z-40 bg-transparent no-drag"
            onMouseDown={closePopover}
            aria-hidden="true"
          />,
          document.body
        )}

      {((mode === 'toast' && toastItems.length > 0) || mode === 'manual') &&
        anchorRect &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              top: anchorRect.bottom + 6,
              left: Math.max(
                8,
                Math.min(window.innerWidth - popoverWidth - 8, anchorRect.right - popoverWidth)
              ),
              width: popoverWidth
            }}
            className="fixed z-popover liquid-glass-menu rounded-xl py-1.5 select-none context-menu-animate context-menu-origin-top-right"
            onMouseDown={(event) => event.stopPropagation()}
            onMouseEnter={mode === 'toast' ? clearAutoCloseTimer : undefined}
            onMouseLeave={mode === 'toast' ? startAutoCloseTimer : undefined}
          >
            {mode === 'toast' ? (
              <>
                <div className="px-3 pt-1 pb-1.5 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-label font-medium text-neutral-700 dark:text-neutral-200 shrink-0">
                      {toastSummaryLabel(toastItems)}
                    </span>
                    <span className="text-caption text-neutral-400 dark:text-neutral-500 truncate">
                      保存至「下载」
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={switchToManualFromToast}
                      className="h-6 px-1.5 rounded-md text-caption text-primary hover:bg-primary-fill/10 transition-colors"
                    >
                      全部 ({items.length})
                    </button>
                    <button
                      type="button"
                      title="收起"
                      onClick={closePopover}
                      className="w-5 h-5 rounded-md flex items-center justify-center text-neutral-400 hover:text-neutral-700 hover:bg-black/5 dark:text-neutral-500 dark:hover:text-neutral-200 dark:hover:bg-white/10 transition-colors"
                    >
                      <AppIcon name="close" size={14} />
                    </button>
                  </div>
                </div>
                <div className="py-0.5">
                  {toastItems.map((item) => (
                    <DownloadItemRow
                      key={item.id}
                      item={item}
                      compact={true}
                      isDuplicate={duplicateIds.has(item.id)}
                      isRecentCompleted={
                        item.state === 'completed' &&
                        item.completedAt !== undefined &&
                        now - item.completedAt <= RECENT_COMPLETED_MS
                      }
                      errorText={rowErrors[item.id]}
                      onOpen={handleRowClick}
                      onAction={handleAction}
                    />
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="px-3 pt-1 pb-1.5 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-label font-medium text-neutral-700 dark:text-neutral-200">
                      下载记录
                    </span>
                    <span className="text-caption text-neutral-400 dark:text-neutral-500 tabular-nums">
                      ({items.length})
                    </span>
                  </div>
                  <span className="text-caption text-neutral-400 dark:text-neutral-500 shrink-0">
                    保存至「下载」
                  </span>
                </div>
                {items.length === 0 ? (
                  <div className="px-3 py-3 text-label text-neutral-400 dark:text-neutral-500">
                    暂无下载
                  </div>
                ) : (
                  <div className="max-h-[340px] overflow-y-auto py-0.5">
                    {items.map((item) => (
                      <DownloadItemRow
                        key={item.id}
                        item={item}
                        compact={false}
                        isDuplicate={duplicateIds.has(item.id)}
                        isRecentCompleted={
                          item.state === 'completed' &&
                          item.completedAt !== undefined &&
                          now - item.completedAt <= RECENT_COMPLETED_MS
                        }
                        errorText={rowErrors[item.id]}
                        onOpen={handleRowClick}
                        onAction={handleAction}
                      />
                    ))}
                  </div>
                )}
                <div className="border-t border-black/[0.06] dark:border-white/[0.08] mt-1 px-3 pt-1.5 pb-1 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={handleOpenFolder}
                    className="h-7 px-2 rounded-md text-label text-neutral-500 dark:text-neutral-400 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                  >
                    打开下载文件夹
                  </button>
                  <button
                    type="button"
                    onClick={handleClear}
                    disabled={!hasClearableItems}
                    className={`h-7 px-2 rounded-md text-label transition-colors ${
                      hasClearableItems
                        ? 'text-neutral-500 dark:text-neutral-400 hover:bg-black/5 dark:hover:bg-white/10'
                        : 'text-neutral-300 dark:text-neutral-600 cursor-not-allowed'
                    }`}
                  >
                    清除列表
                  </button>
                </div>
              </>
            )}
          </div>,
          document.body
        )}
    </>
  )
}

const BrowserDownloadsButton = memo(BrowserDownloadsButtonInner)
export default BrowserDownloadsButton
