import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import { registerBrowserUsePane, unregisterBrowserUsePane } from '../services/browserUseBridge'
import type { AgentControlCursorState } from '../components/pane-surfaces/web/AgentControlOverlay'
import type { AgentCursorKind } from '../components/pane-surfaces/web/agentCursorSvg'

export interface UseBrowserUseWebviewOptions {
  enabled: boolean
  paneId: string
  webviewRef: RefObject<Electron.WebviewTag>
  visible: boolean
  isHibernated: boolean
  unregisterWhenHibernated?: boolean
  kind: 'browser' | 'ai'
  surface: 'workbench' | 'free'
  label?: string
  platformId?: string
  getUrl: () => string
  onNavigationIntent?: () => void
  onOverlayActive?: () => void
}

export interface UseBrowserUseWebviewResult {
  reportWebviewReady: (wcId: number) => void
  overlayActive: boolean
  overlayCursor: AgentControlCursorState | null
  handleOverlayRelease: () => void
  wcIdRef: MutableRefObject<number | null>
  /** 同步控制态（active && !released），供历史记录等原生 DOM 监听读取 */
  isControllingRef: MutableRefObject<boolean>
}

function buildMetaSignature(meta: {
  paneId: string
  kind: 'browser' | 'ai'
  surface: 'workbench' | 'free'
  label?: string
  platformId?: string
}): string {
  return `${meta.paneId}\0${meta.kind}\0${meta.surface}\0${meta.label ?? ''}\0${meta.platformId ?? ''}`
}

/**
 * 可复用的 webview browser-use 生命周期与控制遮罩 Hook。
 * 统一承载 WebTabView（浏览器面板）与 WebviewCard（opt-in Web AI 面板）的
 * 目标注册/注销、崩溃换绑、休眠/隐藏门控、指针坐标换算与接管释放逻辑。
 */
export function useBrowserUseWebview({
  enabled,
  paneId,
  webviewRef,
  visible,
  isHibernated,
  unregisterWhenHibernated = false,
  kind,
  surface,
  label,
  platformId,
  getUrl,
  onNavigationIntent,
  onOverlayActive
}: UseBrowserUseWebviewOptions): UseBrowserUseWebviewResult {
  const shouldBeRegistered = enabled && visible && (!unregisterWhenHibernated || !isHibernated)

  const wcIdRef = useRef<number | null>(null)
  const registeredRef = useRef(false)
  const lastRegisteredPaneIdRef = useRef(paneId)
  const lastMetaSignatureRef = useRef('')

  const [overlayActive, setOverlayActive] = useState(false)
  const [overlayCursor, setOverlayCursor] = useState<AgentControlCursorState | null>(null)
  const overlayReleasedRef = useRef(false)
  const overlayWasActiveRef = useRef(false)
  const isControllingRef = useRef(false)

  const getUrlRef = useRef(getUrl)
  getUrlRef.current = getUrl
  const onNavigationIntentRef = useRef(onNavigationIntent)
  onNavigationIntentRef.current = onNavigationIntent
  const onOverlayActiveRef = useRef(onOverlayActive)
  onOverlayActiveRef.current = onOverlayActive
  const latestRef = useRef({
    shouldBeRegistered,
    paneId,
    kind,
    surface,
    label,
    platformId
  })
  latestRef.current = {
    shouldBeRegistered,
    paneId,
    kind,
    surface,
    label,
    platformId
  }

  const reportWebviewReady = useCallback((wcId: number): void => {
    const latest = latestRef.current
    if (wcIdRef.current !== null && wcIdRef.current !== wcId) {
      if (registeredRef.current) {
        registeredRef.current = false
        lastMetaSignatureRef.current = ''
        unregisterBrowserUsePane(lastRegisteredPaneIdRef.current || latest.paneId, wcIdRef.current)
      }
    }
    wcIdRef.current = wcId
    if (!latest.shouldBeRegistered) return
    const signature = buildMetaSignature(latest)
    if (!registeredRef.current || lastMetaSignatureRef.current !== signature) {
      registeredRef.current = true
      lastRegisteredPaneIdRef.current = latest.paneId
      lastMetaSignatureRef.current = signature
      registerBrowserUsePane(latest.paneId, wcId, getUrlRef.current(), {
        kind: latest.kind,
        surface: latest.surface,
        label: latest.label,
        platformId: latest.platformId
      })
    }
  }, [])

  useEffect(() => {
    const wcId = wcIdRef.current
    if (wcId === null) return
    if (!shouldBeRegistered) {
      if (registeredRef.current) {
        registeredRef.current = false
        lastMetaSignatureRef.current = ''
        unregisterBrowserUsePane(lastRegisteredPaneIdRef.current || paneId, wcId)
      }
      overlayWasActiveRef.current = false
      overlayReleasedRef.current = false
      isControllingRef.current = false
      setOverlayActive(false)
      setOverlayCursor(null)
      return
    }
    const signature = buildMetaSignature({ paneId, kind, surface, label, platformId })
    if (!registeredRef.current || lastMetaSignatureRef.current !== signature) {
      registeredRef.current = true
      lastRegisteredPaneIdRef.current = paneId
      lastMetaSignatureRef.current = signature
      registerBrowserUsePane(paneId, wcId, getUrlRef.current(), {
        kind,
        surface,
        label,
        platformId
      })
    }
  }, [shouldBeRegistered, paneId, kind, surface, label, platformId])

  useEffect(() => {
    return () => {
      const wcId = wcIdRef.current
      if (wcId !== null && registeredRef.current) {
        registeredRef.current = false
        lastMetaSignatureRef.current = ''
        unregisterBrowserUsePane(lastRegisteredPaneIdRef.current || latestRef.current.paneId, wcId)
      }
      wcIdRef.current = null
    }
  }, [])

  const handleOverlayRelease = useCallback((): void => {
    overlayReleasedRef.current = true
    isControllingRef.current = false
    setOverlayActive(false)
    setOverlayCursor(null)
    const wcId = wcIdRef.current
    if (wcId !== null) {
      void window.api.browserUseOverlayReleased({ wcId }).catch(() => undefined)
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    const unsubOverlayState = window.api.onBrowserUseOverlayState(({ wcId, active }) => {
      if (wcIdRef.current === null || wcId !== wcIdRef.current) return
      if (active && !overlayWasActiveRef.current) {
        overlayReleasedRef.current = false
      }
      if (active) onOverlayActiveRef.current?.()
      overlayWasActiveRef.current = active
      isControllingRef.current = active && !overlayReleasedRef.current
      setOverlayActive(active)
      if (!active) setOverlayCursor(null)
    })

    const unsubCursorMove = window.api.onBrowserUseCursorMove(({ wcId, x, y, vw, kind: cursorKind }) => {
      if (wcIdRef.current === null || wcId !== wcIdRef.current) return
      if (overlayReleasedRef.current) return
      const webview = webviewRef.current
      if (!webview || vw <= 0) return
      const elementWidth = webview.clientWidth
      if (elementWidth <= 0) return
      const scale = elementWidth / vw
      setOverlayCursor({ x: x * scale, y: y * scale, kind: cursorKind as AgentCursorKind })
    })

    const unsubOverlayRelease = window.api.onBrowserUseOverlayRelease(({ wcId }) => {
      if (wcIdRef.current === null || wcId !== wcIdRef.current) return
      handleOverlayRelease()
    })

    const unsubNavIntent = window.api.onBrowserUseNavigationIntent(({ wcId }) => {
      if (wcIdRef.current === null || wcId !== wcIdRef.current) return
      onNavigationIntentRef.current?.()
    })

    return () => {
      unsubOverlayState()
      unsubCursorMove()
      unsubOverlayRelease()
      unsubNavIntent()
    }
  }, [enabled, webviewRef, handleOverlayRelease])

  return {
    reportWebviewReady,
    overlayActive,
    overlayCursor,
    handleOverlayRelease,
    wcIdRef,
    isControllingRef
  }
}
