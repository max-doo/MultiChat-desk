import { useEffect, useState, type RefObject } from 'react'
import type { ExternalAuthStatus } from '../../../shared/types/sessionCookies'
import { AppIcon } from './icons/AppIcon'

interface ExternalAuthOverlayProps {
  webviewRef: RefObject<Electron.WebviewTag | null>
}

export default function ExternalAuthOverlay({ webviewRef }: ExternalAuthOverlayProps): JSX.Element | null {
  const [status, setStatus] = useState<ExternalAuthStatus | null>(null)
  const [wcId, setWcId] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const syncWcId = (): void => {
      const el = webviewRef.current
      if (!el) return
      try {
        const id = el.getWebContentsId()
        if (typeof id === 'number' && Number.isFinite(id)) {
          setWcId(id)
        }
      } catch {
        // webview 尚未完成 attach/dom-ready 时忽略
      }
    }

    syncWcId()
    const el = webviewRef.current
    el?.addEventListener('dom-ready', syncWcId)

    let active = true
    void window.api.sessionGetExternalAuthStatus().then((res) => {
      if (!active) return
      if (res.success && res.data) {
        syncWcId()
        setStatus(res.data)
      }
    })

    const unsubscribe = window.api.onExternalAuthStatus((next) => {
      syncWcId()
      setStatus(next)
      if (next.phase !== 'waiting_browser') {
        setBusy(false)
      }
    })

    return () => {
      active = false
      el?.removeEventListener('dom-ready', syncWcId)
      unsubscribe()
    }
  }, [webviewRef])

  if (!status || status.phase === 'idle' || status.targetWcId === undefined || wcId !== status.targetWcId) {
    return null
  }

  const handleFinish = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await window.api.sessionFinishExternalGoogleLogin()
    } finally {
      setBusy(false)
    }
  }

  const handleCancel = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await window.api.sessionCancelExternalGoogleLogin()
    } finally {
      setBusy(false)
    }
  }

  const handleRetry = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await window.api.sessionStartExternalGoogleLogin({
        targetWcId: wcId,
        targetUrl: status.targetUrl
      })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center bg-app/90 p-4 backdrop-blur-sm">
      <div className="w-full max-w-sm space-y-3 rounded-2xl liquid-glass-modal p-5 text-center">
        {status.phase === 'waiting_browser' && (
          <>
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-primary-fill/10 text-primary">
              <AppIcon name="open_in_new" size={24} />
            </div>
            <div className="space-y-1">
              <div className="text-body font-medium text-text-primary">
                正在通过 {status.browserName || '系统浏览器'} 完成 Google 登录
              </div>
              <p className="text-caption text-text-secondary">
                请在弹出的浏览器窗口中登录 Google 账号；登录完成后关闭该窗口即可自动同步。
              </p>
              {status.message && (
                <p className="pt-1 text-caption text-primary">{status.message}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void handleFinish()
                }}
                className="flex h-9 items-center gap-1.5 rounded-lg bg-primary-fill px-4 text-body font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <AppIcon name="refresh" size={14} />
                <span>我已登录，立即同步</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void handleCancel()
                }}
                className="h-9 rounded-lg border border-gray-200 bg-sidebar px-4 text-body text-text-secondary transition-colors hover:bg-gray-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
              >
                取消
              </button>
            </div>
          </>
        )}

        {status.phase === 'extracting' && (
          <>
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-primary-fill/10 text-primary">
              <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
            <div className="space-y-1">
              <div className="text-body font-medium text-text-primary">正在同步登录态…</div>
              <p className="text-caption text-text-secondary">
                {status.message || '正在读取浏览器登录 Cookie 并刷新当前页面'}
              </p>
            </div>
          </>
        )}

        {status.phase === 'success' && (
          <>
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <AppIcon name="check_circle" size={24} />
            </div>
            <div className="space-y-1">
              <div className="text-body font-medium text-text-primary">登录态已同步</div>
              <p className="text-caption text-text-secondary">
                {status.message || `已导入 ${status.importedCount ?? 0} 条 Cookie，正在刷新页面…`}
              </p>
            </div>
          </>
        )}

        {status.phase === 'error' && (
          <>
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-rose-500/10 text-rose-600 dark:text-rose-400">
              <AppIcon name="error" size={24} />
            </div>
            <div className="space-y-1">
              <div className="text-body font-medium text-text-primary">未能完成自动同步</div>
              {status.message && (
                <p className="break-words text-caption text-text-secondary">{status.message}</p>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void handleRetry()
                }}
                className="flex h-9 items-center gap-1.5 rounded-lg bg-primary-fill px-4 text-body font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <AppIcon name="open_in_new" size={14} />
                <span>重新打开浏览器登录</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void handleCancel()
                }}
                className="h-9 rounded-lg border border-gray-200 bg-sidebar px-4 text-body text-text-secondary transition-colors hover:bg-gray-100 disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:hover:bg-white/10"
              >
                关闭
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
