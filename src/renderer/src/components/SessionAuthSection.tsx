import { useEffect, useState } from 'react'
import type { ExternalAuthStatus } from '../../../shared/types/sessionCookies'
import { AppIcon } from './icons/AppIcon'

interface FeedbackState {
  tone: 'error' | 'success' | 'info'
  message: string
}

const secondaryBtnClass =
  'flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3.5 text-body font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50 dark:border-white/10 dark:bg-white/5'

const smallSecondaryBtnClass =
  'flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-gray-200 bg-sidebar px-3 text-label font-medium text-text-secondary transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50 dark:border-white/10 dark:bg-white/5'

function FeedbackBanner({
  feedback,
  onDismiss
}: {
  feedback: FeedbackState
  onDismiss: () => void
}): JSX.Element {
  const toneClass =
    feedback.tone === 'error'
      ? 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300'
      : feedback.tone === 'success'
        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
        : 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-500/30 dark:bg-blue-500/10 dark:text-blue-300'

  const iconName = feedback.tone === 'error' ? 'error' : 'check_circle'

  return (
    <div className={`flex items-start justify-between gap-2 rounded-lg border px-3 py-2 text-label ${toneClass}`}>
      <div className="flex min-w-0 items-start gap-2">
        <AppIcon name={iconName} size={16} className="mt-0.5 shrink-0" />
        <span className="break-words">{feedback.message}</span>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="shrink-0 opacity-70 transition-opacity hover:opacity-100"
        aria-label="关闭提示"
      >
        <AppIcon name="close" size={14} />
      </button>
    </div>
  )
}

export default function SessionAuthSection(): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [startingExternalLogin, setStartingExternalLogin] = useState(false)
  const [externalAuthStatus, setExternalAuthStatus] = useState<ExternalAuthStatus | null>(null)
  const [confirmingClearGoogle, setConfirmingClearGoogle] = useState(false)
  const [clearingGoogle, setClearingGoogle] = useState(false)
  const [googleFeedback, setGoogleFeedback] = useState<FeedbackState | null>(null)

  const [cookieJson, setCookieJson] = useState('')
  const [importingCookies, setImportingCookies] = useState(false)
  const [importFeedback, setImportFeedback] = useState<FeedbackState | null>(null)

  useEffect(() => {
    let active = true
    void window.api.sessionGetExternalAuthStatus().then((res) => {
      if (!active) return
      if (res.success && res.data) {
        setExternalAuthStatus(res.data)
      }
    })

    const unsubscribe = window.api.onExternalAuthStatus((next) => {
      setExternalAuthStatus(next)
      if (next.phase === 'success') {
        const reloadPart =
          next.reloadedWebviews && next.reloadedWebviews > 0
            ? `，已自动刷新 ${next.reloadedWebviews} 个窗口`
            : ''
        setGoogleFeedback({
          tone: 'success',
          message: `已从 ${next.browserName || '系统浏览器'} 同步 ${next.importedCount ?? 0} 条 Cookie${reloadPart}`
        })
      } else if (next.phase === 'error' && next.message) {
        setGoogleFeedback({
          tone: 'error',
          message: next.message
        })
      }
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const isWaitingBrowser = externalAuthStatus?.phase === 'waiting_browser'
  const isExtracting = externalAuthStatus?.phase === 'extracting'
  const externalBusy = startingExternalLogin || isWaitingBrowser || isExtracting

  useEffect(() => {
    if (isWaitingBrowser || isExtracting) {
      setExpanded(true)
    }
  }, [isWaitingBrowser, isExtracting])

  const handleStartExternalGoogleLogin = async (): Promise<void> => {
    if (externalBusy) return
    setStartingExternalLogin(true)
    setGoogleFeedback(null)
    try {
      const res = await window.api.sessionStartExternalGoogleLogin()
      if (!res.success) {
        setGoogleFeedback({ tone: 'error', message: res.error || '启动系统浏览器登录失败' })
      }
    } catch {
      setGoogleFeedback({ tone: 'error', message: '启动系统浏览器登录失败' })
    } finally {
      setStartingExternalLogin(false)
    }
  }

  const handleFinishExternalLogin = async (): Promise<void> => {
    await window.api.sessionFinishExternalGoogleLogin()
  }

  const handleCancelExternalLogin = async (): Promise<void> => {
    await window.api.sessionCancelExternalGoogleLogin()
    setGoogleFeedback(null)
  }

  const handleConfirmClearGoogle = async (): Promise<void> => {
    if (clearingGoogle) return
    setClearingGoogle(true)
    setGoogleFeedback(null)
    try {
      const res = await window.api.sessionClearGoogleCookies()
      if (res.success && res.data) {
        const { removed, reloadedWebviews } = res.data
        const reloadHint =
          reloadedWebviews > 0
            ? `，已刷新 ${reloadedWebviews} 个相关窗口`
            : ''
        setGoogleFeedback({
          tone: 'success',
          message: `已清除 ${removed} 条 Google 域 Cookie 与 accounts.google.com 缓存${reloadHint}`
        })
      } else {
        setGoogleFeedback({ tone: 'error', message: res.error || '清除失败' })
      }
    } catch {
      setGoogleFeedback({ tone: 'error', message: '清除失败' })
    } finally {
      setClearingGoogle(false)
      setConfirmingClearGoogle(false)
    }
  }

  const handlePasteFromClipboard = async (): Promise<void> => {
    setImportFeedback(null)
    try {
      const text = await window.api.readClipboardText()
      if (!text.trim()) {
        setImportFeedback({ tone: 'info', message: '剪贴板为空' })
        return
      }
      setCookieJson(text)
    } catch {
      setImportFeedback({ tone: 'error', message: '读取剪贴板失败' })
    }
  }

  const handleImportCookies = async (): Promise<void> => {
    if (importingCookies) return
    if (!cookieJson.trim()) {
      setImportFeedback({ tone: 'error', message: '请先粘贴 Cookie JSON 数据' })
      return
    }
    setImportingCookies(true)
    setImportFeedback(null)
    try {
      const res = await window.api.sessionImportCookiesJson(cookieJson)
      if (res.success && res.data) {
        const { imported, skipped, failed, domains, reloadedWebviews } = res.data
        if (imported > 0) {
          setCookieJson('')
          const domainText = domains.length > 0 ? `（涉及域名：${domains.join(', ')}）` : ''
          const reloadText =
            reloadedWebviews > 0
              ? `，已自动刷新 ${reloadedWebviews} 个窗口`
              : '；请刷新对应 AI 窗口使登录态生效'
          const extraParts: string[] = []
          if (skipped > 0) extraParts.push(`跳过 ${skipped} 条无效或已过期`)
          if (failed > 0) extraParts.push(`${failed} 条写入失败`)
          const extraText = extraParts.length > 0 ? `（${extraParts.join('，')}）` : ''
          setImportFeedback({
            tone: 'success',
            message: `已导入 ${imported} 条 Cookie${domainText}${reloadText}${extraText}`
          })
        } else {
          setImportFeedback({
            tone: 'error',
            message: `未能导入有效 Cookie（跳过 ${skipped} 条，失败 ${failed} 条），请检查 JSON 内容与有效期`
          })
        }
      } else {
        setImportFeedback({ tone: 'error', message: res.error || '导入 Cookie 失败' })
      }
    } catch {
      setImportFeedback({ tone: 'error', message: '导入 Cookie 失败' })
    } finally {
      setImportingCookies(false)
    }
  }

  return (
    <div className="rounded-xl glass-panel p-4">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between gap-4 text-left"
      >
        <div className="min-w-0">
          <div className="text-body font-medium text-text-primary">登录异常排错</div>
          <div className="mt-0.5 text-caption text-text-secondary">
            外部浏览器同步、Cookie 导入与清除 Google 登录态
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 text-label text-text-secondary">
          <span>{expanded ? '收起' : '展开'}</span>
          <AppIcon
            name="expand_more"
            size={16}
            className={`transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        </div>
      </button>

      {expanded && (
        <div className="mt-4 space-y-4 border-t border-black/5 pt-4 dark:border-white/5">
          {/* Block 1: 系统浏览器登录并自动同步 + Google 登录态清理 */}
          <div className="space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="text-body font-medium text-text-primary">系统浏览器登录并自动同步</div>
                <div className="mt-0.5 text-caption text-text-secondary">
                  仅当应用内登录触发风控拦截时作为兜底，拉起本机 Chrome / Edge 独立窗口完成 Google 登录，关闭浏览器后自动读取 Cookie 同步到应用（不影响日常浏览器数据与其他平台）
                </div>
              </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {isWaitingBrowser ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    void handleFinishExternalLogin()
                  }}
                  className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary-fill px-3.5 text-body font-medium text-white transition-opacity hover:opacity-90"
                >
                  <AppIcon name="refresh" size={14} />
                  <span>我已登录，立即同步</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void handleCancelExternalLogin()
                  }}
                  className={secondaryBtnClass}
                >
                  <span>取消</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={externalBusy || clearingGoogle}
                onClick={() => {
                  void handleStartExternalGoogleLogin()
                }}
                className={secondaryBtnClass}
              >
                <AppIcon name="open_in_new" size={14} />
                <span>
                  {isExtracting
                    ? '正在同步…'
                    : startingExternalLogin
                      ? '启动中…'
                      : '系统浏览器登录并同步'}
                </span>
              </button>
            )}
            {confirmingClearGoogle ? (
              <div className="flex items-center gap-1.5">
                <span className="text-caption text-rose-600 dark:text-rose-300">确认清除？</span>
                <button
                  type="button"
                  disabled={clearingGoogle}
                  onClick={() => {
                    void handleConfirmClearGoogle()
                  }}
                  className="h-9 rounded-lg bg-red-600 px-3 text-body font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {clearingGoogle ? '清除中…' : '确认'}
                </button>
                <button
                  type="button"
                  disabled={clearingGoogle}
                  onClick={() => setConfirmingClearGoogle(false)}
                  className="h-9 rounded-lg border border-gray-200 bg-sidebar px-3 text-body text-text-secondary transition-colors hover:bg-gray-100 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={clearingGoogle || externalBusy}
                onClick={() => {
                  setGoogleFeedback(null)
                  setConfirmingClearGoogle(true)
                }}
                className={secondaryBtnClass}
              >
                <AppIcon name="delete_sweep" size={14} />
                <span>清除 Google 登录态</span>
              </button>
            )}
          </div>
        </div>

        {(isWaitingBrowser || isExtracting) && (
          <FeedbackBanner
            feedback={{
              tone: 'info',
              message: isExtracting
                ? `正在从 ${externalAuthStatus?.browserName || '系统浏览器'} 读取登录 Cookie 并刷新窗口…`
                : externalAuthStatus?.message ||
                  `已打开独立 ${externalAuthStatus?.browserName || '系统浏览器'} 窗口，完成 Google 登录后关闭窗口（或点击上方“我已登录，立即同步”）即可自动生效`
            }}
            onDismiss={() => {
              void handleCancelExternalLogin()
            }}
          />
        )}

        {googleFeedback && !isWaitingBrowser && !isExtracting && (
          <FeedbackBanner
            feedback={googleFeedback}
            onDismiss={() => setGoogleFeedback(null)}
          />
        )}
      </div>

      <div className="border-t border-black/5 dark:border-white/5" />

      {/* Block 2: 外部浏览器 Cookie JSON 导入 */}
      <div className="space-y-3">
        <div className="min-w-0">
          <div className="text-body font-medium text-text-primary">导入外部浏览器 Cookie（JSON）</div>
          <div className="mt-0.5 text-caption text-text-secondary">
            在 Chrome / Edge 登录目标站点（如 gemini.google.com）后，通过 Cookie-Editor 等插件导出 JSON 粘贴到下方即可复用登录态。Cookie 仅写入本地会话，不会上传或记录日志。
          </div>
        </div>

        <textarea
          value={cookieJson}
          onChange={(e) => setCookieJson(e.target.value)}
          placeholder='[{"domain": ".google.com", "name": "...", "value": "..."}]'
          rows={4}
          spellCheck={false}
          autoComplete="off"
          disabled={importingCookies}
          className="w-full resize-y rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 py-2 font-mono text-label text-text-primary placeholder:text-text-secondary/60 focus:border-primary focus:bg-white focus:outline-none disabled:opacity-50 dark:border-slate-700/80 dark:bg-slate-800/50 dark:focus:bg-slate-800"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={importingCookies}
              onClick={() => {
                void handlePasteFromClipboard()
              }}
              className={smallSecondaryBtnClass}
            >
              <AppIcon name="content_paste" size={14} />
              <span>从剪贴板粘贴</span>
            </button>
            {cookieJson.length > 0 && (
              <button
                type="button"
                disabled={importingCookies}
                onClick={() => {
                  setCookieJson('')
                  setImportFeedback(null)
                }}
                className={smallSecondaryBtnClass}
              >
                <AppIcon name="close" size={14} />
                <span>清空</span>
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={importingCookies || !cookieJson.trim()}
            onClick={() => {
              void handleImportCookies()
            }}
            className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary-fill px-4 text-body font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <AppIcon name="upload" size={14} />
            <span>{importingCookies ? '导入中…' : '导入 Cookie'}</span>
          </button>
        </div>

        {importFeedback && (
          <FeedbackBanner
            feedback={importFeedback}
            onDismiss={() => setImportFeedback(null)}
          />
        )}
          </div>
        </div>
      )}
    </div>
  )
}
