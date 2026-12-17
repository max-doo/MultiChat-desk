import { useAppearanceStore } from '../store/appearanceStore'
import type { AppThemePreference, DarkGradientPalette } from '../../../shared/types/appAppearance'

const modes: Array<{ value: AppThemePreference; label: string }> = [
  { value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }, { value: 'system', label: '跟随系统' }
]
const palettes: Array<{ value: DarkGradientPalette; label: string; className: string }> = [
  { value: 'horizon-silk', label: '晴蓝融粉', className: 'from-sky-400/40 via-violet-400/30 to-pink-400/40' },
  { value: 'horizon-wave', label: '流波微倾', className: 'from-blue-500/50 via-transparent to-pink-500/40' },
  { value: 'horizon-mist', label: '浅雾柔和', className: 'from-slate-300/40 via-sky-300/30 to-rose-300/30' }
]

export default function AppearanceSettingsSection(): JSX.Element {
  const state = useAppearanceStore()
  const setTheme = (value: AppThemePreference): void => { void window.api.appearanceSetTheme(value) }
  const setPalette = (value: DarkGradientPalette): void => { void window.api.appearanceSetPalette(value) }
  const handleRadioKeyDown = <T extends string,>(event: React.KeyboardEvent<HTMLDivElement>, entries: Array<{ value: T }>, selected: T, setValue: (value: T) => void, attribute: string): void => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const current = entries.findIndex(entry => entry.value === selected)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1 : (current + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1) + entries.length) % entries.length
    setValue(entries[next].value)
    document.querySelector<HTMLButtonElement>('[data-' + attribute + '="' + entries[next].value + '"]')?.focus()
  }
  return <section>
    <div className="space-y-5 rounded-xl glass-panel p-4">
      <div role="radiogroup" aria-label="外观模式" onKeyDown={event => handleRadioKeyDown(event, modes, state.preference, setTheme, 'appearance-mode')} className="grid grid-cols-3 gap-2">
        {modes.map((mode) => <button key={mode.value} data-appearance-mode={mode.value} type="button" role="radio" tabIndex={state.preference === mode.value ? 0 : -1} aria-checked={state.preference === mode.value} onClick={() => setTheme(mode.value)} className={'rounded-lg border p-3 text-label text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ' + (state.preference === mode.value ? 'border-primary bg-primary-fill/10' : 'border-black/10 dark:border-white/10')}>
          <span className={'mb-2 block h-10 rounded-md bg-gradient-to-br ' + ((mode.value === 'dark' || (mode.value === 'system' && state.resolvedTheme === 'dark')) ? 'from-zinc-700 to-zinc-950' : 'from-sky-100 to-white')} />{mode.label}
        </button>)}
      </div>
      <div>
        <div className="mb-2 text-label text-text-secondary">深色底部渐变</div>
        <div role="radiogroup" aria-label="深色底部渐变" onKeyDown={event => handleRadioKeyDown(event, palettes, state.palette, setPalette, 'appearance-palette')} className="grid grid-cols-3 gap-2">
          {palettes.map((palette) => <button key={palette.value} data-appearance-palette={palette.value} type="button" role="radio" tabIndex={state.palette === palette.value ? 0 : -1} aria-checked={state.palette === palette.value} onClick={() => setPalette(palette.value)} className={'overflow-hidden rounded-lg border text-label text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ' + (state.palette === palette.value ? 'border-primary' : 'border-black/10 dark:border-white/10')}>
            <span className={'block h-10 bg-gradient-to-r ' + palette.className} /><span className="block py-1.5">{palette.label}</span>
          </button>)}
        </div>
      </div>
      {state.preference === 'system' && <div className="text-caption text-text-secondary">当前：{state.resolvedTheme === 'dark' ? '深色' : '浅色'}</div>}
    </div>
  </section>
}
