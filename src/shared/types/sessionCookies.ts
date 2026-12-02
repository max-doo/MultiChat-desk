export interface CookieImportResult {
  imported: number
  skipped: number
  failed: number
  domains: string[]
  reloadedWebviews: number
}

export interface GoogleCookieClearResult {
  removed: number
  reloadedWebviews: number
}

export type ExternalAuthPhase = 'idle' | 'waiting_browser' | 'extracting' | 'success' | 'error'

export interface ExternalAuthStatus {
  phase: ExternalAuthPhase
  browserName?: string
  targetWcId?: number
  targetUrl?: string
  message?: string
  importedCount?: number
  reloadedWebviews?: number
  updatedAt: number
}

export interface ExternalGoogleLoginRequest {
  targetUrl?: string
  targetWcId?: number
  fallbackReturnUrl?: string
  addAccount?: boolean
  resumeOAuthUrl?: string
}

