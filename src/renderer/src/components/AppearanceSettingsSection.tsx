import { useRef } from 'react'
import { useAppearanceStore } from '../store/appearanceStore'
import type { AppThemePreference } from '../../../shared/types/appAppearance'
import AppIcon from './icons/AppIcon'

const modes: Array<{ value: AppThemePreference; label: string; icon: string }> = [
  { value: 'light', label: '浅色', icon: 'wb_sunny' },
  { value: 'dark', label: '深色', icon: 'dark_mode' },
  { value: 'system', label: '跟随系统', icon: 'web_asset' }
]
export default function AppearanceSettingsSection(): JSX.Element {
  const state = useAppearanceStore()
  const gradientRequestRef = useRef(0)
  const setTheme = (value: AppThemePreference): void => { void window.api.appearanceSetTheme(value) }
  const setGradientEnabled = (enabled: boolean): void => {
    const requestId = ++gradientRequestRef.current
    const store = useAppearanceStore.getState()
    const previous = store.gradientEnabled
    store.apply({ ...store, gradientEnabled: enabled })
    const rollback = (): void => {
      if (requestId !== gradientRequestRef.current) return
      const current = useAppearanceStore.getState()
      current.apply({ ...current, gradientEnabled: previous })
    }
    try {
      void window.api.appearanceSetGradientEnabled(enabled).then(result => {
        if (requestId !== gradientRequestRef.current) return
        if (result.success && result.data) useAppearanceStore.getState().apply(result.data)
        else rollback()
      }).catch(rollback)
    } catch {
      rollback()
    }
  }
  const handleRadioKeyDown = <T extends string,>(event: React.KeyboardEvent<HTMLDivElement>, entries: Array<{ value: T }>, selected: T, setValue: (value: T) => void, attribute: string): void => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const current = entries.findIndex(entry => entry.value === selected)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 : (current + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + entries.length) % entries.length
    setValue(entries[next].value)
    document.querySelector<HTMLButtonElement>('[data-' + attribute + '="' + entries[next].value + '"]')?.focus()
  }
  return <section>
    <div className="rounded-xl glass-panel px-4">
      <div className="flex min-h-14 items-center justify-between gap-6 border-b border-border-subtle py-3">
        <div className="flex items-center gap-2">
          <span className="text-body text-fg-primary">颜色模式</span>
          {state.preference === 'system' && <span className="text-caption text-fg-muted">当前：{state.resolvedTheme === 'dark' ? '深色' : '浅色'}</span>}
        </div>
        <div role="radiogroup" aria-label="颜色模式" onKeyDown={event => handleRadioKeyDown(event, modes, state.preference, setTheme, 'appearance-mode')} className="inline-flex shrink-0 items-center rounded-lg bg-surface-subtle p-0.5">
          {modes.map((mode) => <button key={mode.value} data-appearance-mode={mode.value} type="button" role="radio" tabIndex={state.preference === mode.value ? 0 : -1} aria-checked={state.preference === mode.value} onClick={() => setTheme(mode.value)} className={'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-label transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ' + (state.preference === mode.value ? 'bg-surface-elevated font-medium text-fg-primary shadow-sm' : 'text-fg-muted hover:text-fg-primary')}>
            <AppIcon name={mode.icon} size={14} />
            <span>{mode.label}</span>
          </button>)}
        </div>
      </div>
      <div className="flex min-h-14 items-center justify-between gap-6 py-3">
        <span className="text-body text-fg-primary">渐变</span>
        <button type="button" role="switch" aria-label="渐变" aria-checked={state.gradientEnabled} onClick={() => setGradientEnabled(!state.gradientEnabled)} className={'relative h-5 w-9 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ' + (state.gradientEnabled ? 'bg-primary-fill' : 'bg-surface-active')}>
          <span className={'absolute top-[2px] h-4 w-4 rounded-full bg-on-fill shadow transition-all ' + (state.gradientEnabled ? 'left-[18px]' : 'left-[2px]')} />
        </button>
      </div>
    </div>
  </section>
}
