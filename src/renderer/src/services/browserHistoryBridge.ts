import type { BrowserHistoryNavigationSource } from '../../../shared/types/browserHistory'

const INTENT_TTL_MS = 10_000

interface NavigationIntent {
  source: BrowserHistoryNavigationSource
  expiresAt: number
}

const intents = new Map<string, NavigationIntent>()

function keyOf(paneId: string, tabId: string): string {
  return `${paneId}::${tabId}`
}

export function markBrowserNavigation(
  paneId: string,
  tabId: string,
  source: BrowserHistoryNavigationSource
): void {
  if (!paneId || !tabId) return
  intents.set(keyOf(paneId, tabId), {
    source,
    expiresAt: Date.now() + INTENT_TTL_MS
  })
}

export function consumeBrowserNavigation(
  paneId: string,
  tabId: string
): BrowserHistoryNavigationSource | null {
  const key = keyOf(paneId, tabId)
  const intent = intents.get(key)
  if (!intent) return null
  intents.delete(key)
  return intent.expiresAt >= Date.now() ? intent.source : null
}
