import type { ResolvedAppTheme } from '../types/appAppearance'

export type ReaderBackgroundTheme = 'auto' | 'light' | 'sepia' | 'green' | 'dark'
export type ReaderThemeMode = 'light' | 'dark'
export type ReaderThemeSurface = 'paper' | 'sepia' | 'green' | 'dark'

export interface ResolvedReaderTheme {
  mode: ReaderThemeMode
  surface: ReaderThemeSurface
}

export function resolveReaderTheme(
  preference: ReaderBackgroundTheme,
  resolvedAppTheme: ResolvedAppTheme
): ResolvedReaderTheme {
  if (preference === 'auto') {
    return resolvedAppTheme === 'dark' ? { mode: 'dark', surface: 'dark' } : { mode: 'light', surface: 'paper' }
  }
  if (preference === 'dark') return { mode: 'dark', surface: 'dark' }
  return { mode: 'light', surface: preference === 'light' ? 'paper' : preference }
}
