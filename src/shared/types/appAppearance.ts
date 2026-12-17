export type AppThemePreference = 'light' | 'dark' | 'system'
export type ResolvedAppTheme = 'light' | 'dark'
export type DarkGradientPalette = 'horizon-silk' | 'horizon-wave' | 'horizon-mist'

export interface AppThemeState {
  preference: AppThemePreference
  resolvedTheme: ResolvedAppTheme
  palette: DarkGradientPalette
  revision: number
}

export const DEFAULT_APP_THEME: AppThemePreference = 'light'
export const DEFAULT_DARK_GRADIENT: DarkGradientPalette = 'horizon-silk'

export function isAppThemePreference(value: unknown): value is AppThemePreference {
  return value === 'light' || value === 'dark' || value === 'system'
}

export function isDarkGradientPalette(value: unknown): value is DarkGradientPalette {
  return value === 'horizon-silk' || value === 'horizon-wave' || value === 'horizon-mist'
}
