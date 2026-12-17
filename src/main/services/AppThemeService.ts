import { BrowserWindow, nativeTheme } from 'electron'
import type Store from 'electron-store'
import {
  DEFAULT_APP_THEME,
  isAppThemePreference,
  type AppThemeState,
  type AppThemePreference,
  type ResolvedAppTheme
} from '../../shared/types/appAppearance'

const LIGHT_MAIN_BG = '#EBF4FF'
const LIGHT_AUX_BG = '#FFFFFF'
const DARK_BG = '#101115'
const READER_MIGRATION_KEY = 'workbench_readerThemeAutoVersion'

export class AppThemeService {
  private state: AppThemeState
  private initialized = false
  private syncingNativeTheme = false

  constructor(
    private readonly store: Store<Record<string, unknown>>,
    private readonly getMainWindow: () => BrowserWindow | null,
    private readonly getTransparentToolbarWindow: () => BrowserWindow | null
  ) {
    const preference = this.readPreference()
    const gradientEnabled = this.readGradientEnabled()
    this.state = { preference, resolvedTheme: this.resolve(preference), gradientEnabled, revision: 0 }
  }

  initialize(): void {
    if (this.initialized) return
    this.migrateReaderPreferences()
    this.applyNativeThemeSource(this.state.preference)
    const resolvedTheme = this.resolve(this.state.preference)
    this.state = { ...this.state, resolvedTheme }
    this.initialized = true
    nativeTheme.on('updated', this.handleNativeThemeUpdated)
  }

  getState(): AppThemeState { return { ...this.state } }

  getWindowBackground(kind: 'main' | 'aux' | 'transparent'): string {
    if (kind === 'transparent') return '#00000000'
    if (this.state.resolvedTheme === 'dark') return DARK_BG
    return kind === 'main' ? LIGHT_MAIN_BG : LIGHT_AUX_BG
  }

  setPreference(value: unknown): AppThemeState {
    if (!isAppThemePreference(value)) throw new Error('外观模式无效')
    this.store.set('appearanceTheme', value)
    this.updateForPreference(value, this.state.gradientEnabled)
    return this.getState()
  }

  setGradientEnabled(value: unknown): AppThemeState {
    if (typeof value !== 'boolean') throw new Error('渐变开关无效')
    this.store.set('appearanceGradientEnabled', value)
    this.update({ ...this.state, gradientEnabled: value })
    return this.getState()
  }

  reloadFromStore(): AppThemeState {
    this.migrateReaderPreferences()
    const preference = this.readPreference()
    this.updateForPreference(preference, this.readGradientEnabled())
    return this.getState()
  }

  private readPreference(): AppThemePreference {
    const value = this.store.get('appearanceTheme')
    return isAppThemePreference(value) ? value : DEFAULT_APP_THEME
  }

  private readGradientEnabled(): boolean {
    const value = this.store.get('appearanceGradientEnabled')
    return typeof value === 'boolean' ? value : true
  }

  private resolve(preference: AppThemePreference): ResolvedAppTheme {
    return preference === 'system' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : preference
  }

  private applyNativeThemeSource(preference: AppThemePreference): void {
    this.syncingNativeTheme = true
    try {
      nativeTheme.themeSource = preference
    } finally {
      this.syncingNativeTheme = false
    }
  }

  private updateForPreference(preference: AppThemePreference, gradientEnabled: boolean): void {
    // themeSource 必须先生效，否则显式主题切到 system 时首次读取仍是旧值。
    this.applyNativeThemeSource(preference)
    this.update({ preference, gradientEnabled, resolvedTheme: this.resolve(preference) })
  }

  private handleNativeThemeUpdated = (): void => {
    if (!this.syncingNativeTheme && this.state.preference === 'system') {
      this.update({ ...this.state, resolvedTheme: this.resolve('system') })
    }
  }

  private update(next: Omit<AppThemeState, 'revision'> & { revision?: number }): void {
    const changed = this.state.preference !== next.preference
      || this.state.resolvedTheme !== next.resolvedTheme
      || this.state.gradientEnabled !== next.gradientEnabled
    if (!changed) return
    const revision = this.state.revision + 1
    this.state = {
      preference: next.preference,
      resolvedTheme: next.resolvedTheme,
      gradientEnabled: next.gradientEnabled,
      revision
    }
    if (this.initialized) {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed()) continue
        if (window !== this.getTransparentToolbarWindow()) {
          const kind = window === this.getMainWindow() ? 'main' : 'aux'
          window.setBackgroundColor(this.getWindowBackground(kind))
          if (process.platform === 'linux' && kind === 'main') {
            window.setTitleBarOverlay({ color: this.getWindowBackground('main'), symbolColor: this.state.resolvedTheme === 'dark' ? '#f4f4f5' : '#333333' })
          }
        }
        if (!window.webContents.isDestroyed()) window.webContents.send('appearance:changed', this.getState())
      }
    }
  }

  private migrateReaderPreferences(): void {
    if (this.store.has(READER_MIGRATION_KEY)) return
    for (const key of ['workbench_markdownBgTheme', 'workbench_pdfBgTheme', 'workbench_pptxBgTheme']) {
      if (this.store.get(key) === 'light') this.store.set(key, 'auto')
    }
    this.store.set(READER_MIGRATION_KEY, 1)
  }
}
