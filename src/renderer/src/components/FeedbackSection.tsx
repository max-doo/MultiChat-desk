import { useCallback, useEffect, useRef, useState } from 'react'
import { FEEDBACK_SURVEY_URL, openFeedbackInBrowser } from '../config/feedback'
import { AppIcon } from './icons/AppIcon'

interface FeedbackSectionProps {
  /** 仅在「关于」分页激活过后再挂载 webview，避免打开设置即拉起额外 Chromium 进程 */
  active: boolean
}

const secondaryActionClass =
  'flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3 text-label font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:bg-white/5'

/**
 * 设置页 - 关于分页内嵌飞书反馈问卷区块。
 * 使用 Electron <webview> 绕过第三方表单的 X-Frame-Options/CSP 嵌套限制，
 * 并在右上角保留「在浏览器中打开」兜底入口。
 */
export default function FeedbackSection({ active }: FeedbackSectionProps): JSX.Element {
  const surveyUrl = FEEDBACK_SURVEY_URL.trim()
  const hasUrl = surveyUrl.length > 0

  const [hasActivated, setHasActivated] = useState(active)
  const [isLoading, setIsLoading] = useState(hasUrl)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [externalError, setExternalError] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const webviewRef = useRef<Electron.WebviewTag | null>(null)

  useEffect(() => {
    if (active) {
      setHasActivated(true)
    }
  }, [active])

  const shouldMountWebview = hasUrl && hasActivated

  useEffect(() => {
    const webview = webviewRef.current
    if (!webview || !shouldMountWebview) return

    let disposed = false
    let loadTimer: ReturnType<typeof setTimeout> | null = null

    const handleStartLoading = (): void => {
      if (disposed) return
      setIsLoading(true)
      setLoadError(null)
    }

    const handleStopLoading = (): void => {
      if (disposed) return
      setIsLoading(false)
    }

    const handleDomReady = (): void => {
      if (disposed) return
      setIsLoading(false)
      setLoadError(null)
    }

    const handleFailLoad = (event: Electron.DidFailLoadEvent): void => {
      if (disposed || !event.isMainFrame || event.errorCode === -3) return
      setIsLoading(false)
      setLoadError(event.errorDescription || `加载失败 (${event.errorCode})`)
    }

    webview.addEventListener('did-start-loading', handleStartLoading)
    webview.addEventListener('did-stop-loading', handleStopLoading)
    webview.addEventListener('dom-ready', handleDomReady)
    webview.addEventListener('did-fail-load', handleFailLoad)

    const loadSurvey = (): void => {
      if (disposed) return
      setIsLoading(true)
      setLoadError(null)
      try {
        void webview.loadURL(surveyUrl).catch(() => undefined)
      } catch {
        setIsLoading(false)
        setLoadError('无法初始化问卷页面，请尝试在浏览器中打开')
      }
    }

    // 与 WebviewCard 一致：避免冷启动时 <webview src> 不触发导航，改为挂载后主动调用 loadURL
    if (typeof webview.getURL === 'function') {
      try {
        webview.getURL()
        loadSurvey()
      } catch {
        loadTimer = setTimeout(loadSurvey, 180)
      }
    } else {
      loadTimer = setTimeout(loadSurvey, 180)
    }

    return () => {
      disposed = true
      if (loadTimer) clearTimeout(loadTimer)
      webview.removeEventListener('did-start-loading', handleStartLoading)
      webview.removeEventListener('did-stop-loading', handleStopLoading)
      webview.removeEventListener('dom-ready', handleDomReady)
      webview.removeEventListener('did-fail-load', handleFailLoad)
    }
  }, [shouldMountWebview, surveyUrl, reloadNonce])

  const handleOpenExternal = useCallback(async () => {
    setExternalError(null)
    const result = await openFeedbackInBrowser()
    if (!result.success && result.error) {
      setExternalError(result.error)
    }
  }, [])

  const handleReload = useCallback(() => {
    setReloadNonce((n) => n + 1)
  }, [])

  return (
    <div className="rounded-xl glass-panel p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <AppIcon name="add_comment" size={20} className="shrink-0 text-primary" />
          <div className="min-w-0">
            <div className="text-body font-medium text-text-primary">反馈建议与问题提交</div>
            <div className="mt-0.5 text-caption text-text-secondary">
              直接在下方填写飞书问卷，或通过系统浏览器打开提交
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {shouldMountWebview && (
            <button
              type="button"
              onClick={handleReload}
              className={secondaryActionClass}
              title="重新加载问卷"
            >
              <AppIcon name="refresh" size={14} />
              <span>刷新</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void handleOpenExternal()
            }}
            disabled={!hasUrl}
            className={secondaryActionClass}
            title={hasUrl ? '在系统浏览器中打开飞书问卷' : '反馈问卷链接待配置'}
          >
            <AppIcon name="open_in_new" size={14} />
            <span>在浏览器中打开</span>
          </button>
        </div>
      </div>

      {externalError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-label text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
          {externalError}
        </div>
      )}

      {!hasUrl ? (
        <div className="flex h-48 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-black/10 bg-white/40 px-4 text-center dark:border-white/10 dark:bg-white/5">
          <AppIcon name="link" size={20} className="text-text-secondary" />
          <div className="text-body font-medium text-text-primary">飞书问卷链接待配置</div>
          <p className="max-w-md text-caption text-text-secondary">
            提供问卷地址后，将在此区域直接内嵌飞书问卷表单并支持右上角浏览器直达。
          </p>
        </div>
      ) : (
        <div className="relative h-[720px] w-full overflow-hidden rounded-lg border border-black/10 bg-white dark:border-white/10 dark:bg-gray-900">
          {shouldMountWebview && (
            <webview
              ref={webviewRef}
              src="about:blank"
              partition="persist:shared"
              className={`h-full w-full ${loadError ? 'invisible pointer-events-none' : ''}`}
              allowpopups={'true' as unknown as boolean}
            />
          )}

          {isLoading && !loadError && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/85 backdrop-blur-sm dark:bg-gray-900/85">
              <AppIcon name="progress_activity" size={20} className="animate-spin text-primary" />
              <span className="text-label text-text-secondary">正在加载飞书问卷…</span>
            </div>
          )}

          {loadError && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white/95 px-6 text-center dark:bg-gray-900/95">
              <AppIcon name="cloud_off" size={24} className="text-text-secondary" />
              <div className="space-y-1">
                <div className="text-body font-medium text-text-primary">问卷页面加载失败</div>
                <p className="text-caption text-text-secondary">{loadError}</p>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={handleReload} className={secondaryActionClass}>
                  <AppIcon name="refresh" size={14} />
                  <span>重试</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void handleOpenExternal()
                  }}
                  className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-primary-fill px-3 text-label font-medium text-white transition-opacity hover:opacity-90"
                >
                  <AppIcon name="open_in_new" size={14} />
                  <span>在浏览器中打开</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
