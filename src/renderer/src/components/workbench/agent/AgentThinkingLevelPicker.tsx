import { AppIcon } from '../../icons/AppIcon'
import CustomDropdown from '../../CustomDropdown'
import { THINKING_LABELS, type AgentThinkingLevel } from '../../../types/agent'

const BUTTON_CLASS =
  'flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 text-label text-text-secondary transition-colors hover:border-primary/40 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700/80 dark:bg-slate-800/50'

interface AgentThinkingLevelPickerProps {
  /** 可选档位来自所选模型的元数据；仅一档（或空）时不渲染。 */
  levels: AgentThinkingLevel[]
  value: AgentThinkingLevel
  disabled?: boolean
  onChange: (level: AgentThinkingLevel) => void
}

/** 后台模型调用（审批/命名）的思考强度选择器，档位随模型能力动态变化。 */
export function AgentThinkingLevelPicker({
  levels,
  value,
  disabled,
  onChange
}: AgentThinkingLevelPickerProps): JSX.Element | null {
  if (levels.length <= 1) return null
  return (
    <CustomDropdown
      value={value}
      onChange={(next) => onChange(next)}
      disabled={disabled}
      dropdownWidth="w-32 right-0"
      buttonClassName={BUTTON_CLASS}
      renderButton={() => (
        <span className="flex items-center gap-1.5">
          <AppIcon name="psychology" size={15} />
          <span>{THINKING_LABELS[value] ?? value}</span>
        </span>
      )}
      renderContent={(onClose) => (
        <div className="p-1">
          {levels.map((level) => (
            <button
              key={level}
              type="button"
              onClick={() => {
                onChange(level)
                onClose()
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-label transition-colors hover:bg-black/5 dark:hover:bg-white/10 ${
                level === value ? 'text-primary' : 'text-text-primary'
              }`}
            >
              <span>{THINKING_LABELS[level] ?? level}</span>
              {level === value && <AppIcon name="check" size={13} className="shrink-0" />}
            </button>
          ))}
        </div>
      )}
    />
  )
}
