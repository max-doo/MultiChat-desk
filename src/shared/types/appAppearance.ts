export type AppThemePreference = 'light' | 'dark' | 'system'
export type ResolvedAppTheme = 'light' | 'dark'

export interface AppThemeState {
  preference: AppThemePreference
  resolvedTheme: ResolvedAppTheme
  gradientEnabled: boolean
  revision: number
}

export const DEFAULT_APP_THEME: AppThemePreference = 'light'

export function isAppThemePreference(value: unknown): value is AppThemePreference {
  return value === 'light' || value === 'dark' || value === 'system'
}
