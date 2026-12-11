// 浏览器面板下载按钮与气泡（P1-2）
//
// 规格（docs/workbench/browser-chrome-parity-dev-plan.md）：
// - 本次运行出现第一个下载后，按钮出现在剪藏按钮之后、系统浏览器按钮之前；
//   有进行中的下载时外圈显示总体进度环；清空列表后按钮消失。
// - 下载开始时发起下载的浏览器界面自动展开气泡，5 秒后自动收起（悬停不收起），
//   自动展开不挂遮罩；手动点击展开挂全屏透明捕获层（webview 区域点击不冒泡到宿主）。
// - 行显示类型图标/文件名（过长中间截断）/状态行；悬停出现行内动作：
//   完成=在文件夹中显示，进行中=取消，失败或已取消=重试；点击完成的行打开文件。
// - 底部有「打开下载文件夹」与清除列表两个按钮。
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { BrowserDownloadItem } from '../../../../../shared/types/browserDownloads'
import { AppIcon } from '../../icons/AppIcon'
import { useBrowserDownloadsState } from './browserDownloadsStore'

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

function statusText(item: BrowserDownloadItem): string {
  if (item.state === 'progressing') {
    if (item.totalBytes > 0) return `${formatBytes(item.receivedBytes)} / ${formatBytes(item.totalBytes)}`
    return formatBytes(item.receivedBytes) || '下载中'
  }
  if (item.state === 'completed') return formatBytes(item.totalBytes > 0 ? item.totalBytes : item.receivedBytes)
  if (item.state === 'cancelled') return '已取消'
  return '失败'
}

export interface BrowserDownloadsButtonProps {
  /** 宿主 wcId 归属判定：只有发起下载的浏览器界面才自动展开气泡 */
  ownsWcId: (wcId: number) => boolean
}

function BrowserDownloadsButtonInner({ ownsWcId }: BrowserDownloadsButtonProps): JSX.Element | null {
  const { items, everHadDownloads } = useBrowserDownloadsState()
  const [mode, setMode] = useState<'closed' | 'auto' | 'manual'>('closed')
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const autoCloseTimerRef = useRef<number | null>(null)
  const seenStartIdsRef = useRef(new Set<string>())
  const ownsWcIdRef = useRef(ownsWcId)
  ownsWcIdRef.current = ownsWcId
  const modeRef = useRef(mode)
  modeRef.current = mode

  // 总体进度（进行中下载的 received/total 汇总）；未知大小的下载不参与分子分母
  const progressing = items.filter((item) => item.state === 'progressing')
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
      if (modeRef.current === 'auto') setMode('closed')
    }, 5000)
  }, [clearAutoCloseTimer])

  // 新下载开始 → 归属本宿主时自动展开（无遮罩）；5 秒自动收起，悬停暂停
  useEffect(() => {
    for (const item of items) {
      if (item.state !== 'progressing') continue
      if (seenStartIdsRef.current.has(item.id)) continue
      seenStartIdsRef.current.add(item.id)
      if (!ownsWcIdRef.current(item.wcId)) continue
      if (modeRef.current !== 'closed') continue
      setMode('auto')
      startAutoCloseTimer()
    }
    // 清理早已结束的 id，防集合无限增长（本次运行 100 条封顶，容忍宽松清理）
    if (seenStartIdsRef.current.size > 200) {
      const alive = new Set(items.map((item) => item.id))
      for (const id of seenStartIdsRef.current) {
        if (!alive.has(id)) seenStartIdsRef.current.delete(id)
      }
    }
  }, [items, startAutoCloseTimer])

  useEffect(() => {
    return () => clearAutoCloseTimer()
  }, [clearAutoCloseTimer])

  // Esc 关闭（手动/自动通用）
  useEffect(() => {
    if (mode === 'closed') return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMode('closed')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode])

  // 列表清空后气泡失去存在意义，直接收起
  useEffect(() => {
    if (!everHadDownloads && mode !== 'closed') setMode('closed')
  }, [everHadDownloads, mode])

  const openManual = useCallback((): void => {
    clearAutoCloseTimer()
    setMode((prev) => (prev === 'closed' ? 'manual' : 'closed'))
  }, [clearAutoCloseTimer])

  // ── 行内动作 ──
  const handleRowClick = useCallback((item: BrowserDownloadItem): void => {
    if (item.state !== 'completed') return
    void window.api.browserDownloads.open(item.id).catch(() => undefined)
  }, [])

  const handleAction = useCallback((event: React.MouseEvent, item: BrowserDownloadItem, action: 'show' | 'cancel' | 'retry'): void => {
    event.stopPropagation()
    const api = window.api.browserDownloads
    if (action === 'show') void api.showInFolder(item.id).catch(() => undefined)
    else if (action === 'cancel') void api.cancel(item.id).catch(() => undefined)
    else void api.retry(item.id).catch(() => undefined)
  }, [])

  const handleClear = useCallback((): void => {
    void window.api.browserDownloads.clear().catch(() => undefined)
  }, [])

  const handleOpenFolder = useCallback((): void => {
    void window.api.browserDownloads.openFolder().catch(() => undefined)
  }, [])

  if (!everHadDownloads) return null

  const anchorRect = mode !== 'closed' ? btnRef.current?.getBoundingClientRect() ?? null : null

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={openManual}
        title="下载"
        className={`relative w-7 h-7 rounded-md flex items-center justify-center shrink-0 transition-colors ${
          mode !== 'closed'
            ? 'text-primary bg-primary/10'
            : 'text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10'
        }`}
      >
        <AppIcon name="download" size={16} />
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
              strokeDasharray={overallProgress !== null ? `${(overallProgress * 75.4).toFixed(1)} 75.4` : '18.8 56.6'}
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
      </button>

      {/* 手动展开的全屏透明捕获层：webview 区域点击不冒泡到宿主文档，独立捕获负责点外部关闭 */}
      {mode === 'manual' &&
        createPortal(
          <div
          className="fixed inset-0 z-40 bg-transparent no-drag"
            onMouseDown={() => setMode('closed')}
            aria-hidden="true"
          />,
          document.body
        )}

      {mode !== 'closed' && anchorRect &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              top: anchorRect.bottom + 6,
              left: Math.max(8, Math.min(window.innerWidth - 320 - 8, anchorRect.right - 320)),
              width: 320
            }}
            className="fixed z-popover liquid-glass-menu rounded-xl py-1.5 select-none context-menu-animate context-menu-origin-top-right"
            onMouseDown={(event) => event.stopPropagation()}
            onMouseEnter={mode === 'auto' ? clearAutoCloseTimer : undefined}
            onMouseLeave={mode === 'auto' ? startAutoCloseTimer : undefined}
          >
            {items.length === 0 ? (
              <div className="px-3 py-2.5 text-label text-gray-400 dark:text-gray-500">暂无下载</div>
            ) : (
              <div className="max-h-[320px] overflow-y-auto">
                {items.map((item) => (
                  <div
                    key={item.id}
                    onClick={() => handleRowClick(item)}
                    className={`group flex items-center gap-2.5 px-3 py-2 ${
                      item.state === 'completed'
                        ? 'cursor-pointer hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
                        : ''
                    }`}
                  >
                    <AppIcon
                      name={iconNameForFile(item.fileName)}
                      size={17}
                      className="shrink-0 text-gray-500 dark:text-gray-400"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-body text-gray-800 dark:text-gray-100 whitespace-nowrap overflow-hidden">
                        {middleTruncate(item.fileName, 34)}
                      </div>
                      <div
                        className={`text-label ${
                          item.state === 'interrupted'
                            ? 'text-red-500 dark:text-red-400'
                            : 'text-gray-400 dark:text-gray-500'
                        }`}
                      >
                        {statusText(item)}
                      </div>
                    </div>
                    <div className="shrink-0 hidden group-hover:flex items-center">
                      {item.state === 'completed' && (
                        <button
                          type="button"
                          title="在文件夹中显示"
                          onClick={(event) => handleAction(event, item, 'show')}
                          className="w-6 h-6 rounded-md flex items-center justify-center text-gray-500 hover:text-gray-700 hover:bg-black/5 dark:text-gray-400 dark:hover:text-gray-200 dark:hover:bg-white/10"
                        >
                          <AppIcon name="folder_open" size={15} />
                        </button>
                      )}
                      {item.state === 'progressing' && (
                        <button
                          type="button"
                          title="取消"
                          onClick={(event) => handleAction(event, item, 'cancel')}
                          className="w-6 h-6 rounded-md flex items-center justify-center text-gray-500 hover:text-gray-700 hover:bg-black/5 dark:text-gray-400 dark:hover:text-gray-200 dark:hover:bg-white/10"
                        >
                          <AppIcon name="close" size={15} />
                        </button>
                      )}
                      {(item.state === 'interrupted' || item.state === 'cancelled') && (
                        <button
                          type="button"
                          title="重试"
                          onClick={(event) => handleAction(event, item, 'retry')}
                          className="w-6 h-6 rounded-md flex items-center justify-center text-gray-500 hover:text-gray-700 hover:bg-black/5 dark:text-gray-400 dark:hover:text-gray-200 dark:hover:bg-white/10"
                        >
                          <AppIcon name="restart_alt" size={15} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
            <div className="border-t border-black/[0.06] dark:border-white/[0.08] mt-1 px-3 pt-1.5 pb-1 flex items-center justify-between">
              <button
                type="button"
                onClick={handleOpenFolder}
                className="h-7 px-2 rounded-md text-label text-gray-500 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                打开下载文件夹
              </button>
              <button
                type="button"
                onClick={handleClear}
                className="h-7 px-2 rounded-md text-label text-gray-500 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                清除列表
              </button>
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

const BrowserDownloadsButton = memo(BrowserDownloadsButtonInner)
export default BrowserDownloadsButton
