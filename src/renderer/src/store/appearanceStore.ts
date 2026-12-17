import { create } from 'zustand'
import type { AppThemeState } from '../../../shared/types/appAppearance'

interface AppearanceStore extends AppThemeState {
  apply: (state: AppThemeState) => void
}

export const useAppearanceStore = create<AppearanceStore>((set, get) => ({
  ...window.api.appearanceGetInitialState(),
  apply: (state) => {
    if (state.revision < get().revision) return
    document.documentElement.dataset.appTheme = state.resolvedTheme
    document.documentElement.dataset.gradEnabled = String(state.gradientEnabled)
    set(state)
  }
}))

let unsubscribe: (() => void) | null = null

export function initializeAppearance(): void {
  unsubscribe?.()
  const store = useAppearanceStore.getState()
  store.apply(window.api.appearanceGetInitialState())
  unsubscribe = window.api.onAppearanceChanged(state => useAppearanceStore.getState().apply(state))
  void window.api.appearanceGetState().then(result => {
    if (result.success && result.data) useAppearanceStore.getState().apply(result.data)
  }).catch(() => undefined)
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => unsubscribe?.())
}
