import type { ResolvedAppTheme } from '../../../../shared/types/appAppearance'
import { useAppearanceStore } from '../../store/appearanceStore'
import type { ReaderBackgroundTheme } from '../../store/workbenchStore'
import { AppIcon } from '../icons/AppIcon'
import WorkbenchDropDown, { WorkbenchDropDownItem } from './WorkbenchDropDown'

export interface ReaderThemePreset {
  id: ReaderBackgroundTheme
  label: string
  swatch?: string
}

export const READER_THEME_PRESETS: ReaderThemePreset[] = [
  { id: 'auto', label: '跟随应用' },
  { id: 'light', label: '默认纸白', swatch: '#FFFFFF' },
  { id: 'sepia', label: '羊皮纸', swatch: '#F7F1E3' },
  { id: 'green', label: '护眼绿', swatch: '#EAF3EC' },
  { id: 'dark', label: '深邃暗黑', swatch: '#16181E' }
]

function ThemeSwatch({ preset, appTheme }: { preset: ReaderThemePreset; appTheme: ResolvedAppTheme }): JSX.Element {
  if (preset.id === 'auto') {
    return <AppIcon name={appTheme === 'dark' ? 'dark_mode' : 'wb_sunny'} size={16} className="shrink-0" />
  }

  return (
    <span
      className="w-3.5 h-3.5 rounded-full shrink-0 border border-border-strong"
      style={{ background: preset.swatch }}
    />
  )
}

interface WorkbenchReaderThemePickerProps {
  value: ReaderBackgroundTheme
  onChange: (theme: ReaderBackgroundTheme) => void
  /** 限定可选子集（如 PPT 只开 浅色/暗色 两档）；缺省全量四色 */
  options?: ReaderBackgroundTheme[]
}

export default function WorkbenchReaderThemePicker({
  value,
  onChange,
  options
}: WorkbenchReaderThemePickerProps): JSX.Element {
  const presets = options
    ? READER_THEME_PRESETS.filter((item) => options.includes(item.id))
    : READER_THEME_PRESETS
  const current = presets.find((item) => item.id === value) ?? presets[0] ?? READER_THEME_PRESETS[0]
  const appTheme = useAppearanceStore((s) => s.resolvedTheme)

  return (
    <WorkbenchDropDown
      buttonAriaLabel="切换阅读背景颜色"
      buttonTitle={`背景颜色 (${current.label})`}
      buttonClassName="h-8 px-2 flex items-center gap-1.5 rounded-md transition-colors text-body text-fg-muted hover:text-fg-primary hover:bg-surface-hover"
      buttonContent={
        <>
          <ThemeSwatch preset={current} appTheme={appTheme} />
          <span>背景</span>
          <AppIcon name="arrow_drop_down" size={16} />
        </>
      }
    >
      <div className="min-w-[144px]">
        {presets.map((preset) => {
          const active = preset.id === value
          return (
            <WorkbenchDropDownItem
              key={preset.id}
              onClick={() => onChange(preset.id)}
              className={`w-full text-left px-3 py-1.5 flex items-center gap-2.5 transition-colors ${
                active
                  ? 'bg-primary-fill/15 text-primary font-medium'
                  : 'text-fg-primary hover:bg-surface-hover'
              }`}
            >
              <ThemeSwatch preset={preset} appTheme={appTheme} />
              <span className="flex-1 text-body">{preset.label}</span>
              {active && <AppIcon name="check" size={14} className="shrink-0" />}
            </WorkbenchDropDownItem>
          )
        })}
      </div>
    </WorkbenchDropDown>
  )
}
