import { useEffect, useState } from 'react'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import { AppIcon } from '../../icons/AppIcon'
import { WORKBENCH_INPUT_CLASS } from '../../ui/FormControls'

const TOOL_OPTIONS = [
  { value: '*', label: '所有工具' },
  { value: 'bash', label: 'bash' },
  { value: 'powershell', label: 'powershell' },
  { value: 'read', label: 'read' },
  { value: 'write', label: 'write' },
  { value: 'edit', label: 'edit' }
]

const INPUT_CLASS = `${WORKBENCH_INPUT_CLASS} text-label`

export function AgentCommandAllowlistSettings(): JSX.Element {
  const agentConfig = useAgentSessionStore((s) => s.agentConfig)
  const fetchConfig = useAgentSessionStore((s) => s.fetchConfig)
  const addAllowlist = useAgentSessionStore((s) => s.addAllowlist)
  const removeAllowlist = useAgentSessionStore((s) => s.removeAllowlist)
  const [newTool, setNewTool] = useState('*')
  const [newPattern, setNewPattern] = useState('')

  useEffect(() => {
    void fetchConfig()
  }, [fetchConfig])

  const allowlist = agentConfig?.allowlist ?? []

  return (
    <div>
      {allowlist.length > 0 && (
        <div className="mb-2 divide-y divide-black/[0.05] overflow-hidden rounded-lg border border-white/70 bg-white/55 dark:border-white/10 dark:bg-white/5 dark:divide-white/10">
          {allowlist.map((entry) => (
            <div key={entry.id} className="flex items-center gap-2.5 px-3 py-2">
              <span className="shrink-0 rounded bg-black/5 px-1.5 py-0.5 font-mono text-caption text-text-secondary dark:bg-white/10">
                {entry.tool}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono text-label text-text-primary" title={entry.pattern}>
                {entry.pattern}
              </span>
              <button
                type="button"
                onClick={() => void removeAllowlist(entry.id)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-rose-500/10 hover:text-rose-500"
                title="移除"
              >
                <AppIcon name="delete" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <select
          value={newTool}
          onChange={(e) => setNewTool(e.target.value)}
          className={`w-28 shrink-0 ${INPUT_CLASS}`}
        >
          {TOOL_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <input
          type="text"
          value={newPattern}
          onChange={(e) => setNewPattern(e.target.value)}
          placeholder="输入命令前缀（如 git status）"
          className={`min-w-0 flex-1 font-mono ${INPUT_CLASS}`}
        />
        <button
          type="button"
          onClick={() => {
            const pattern = newPattern.trim()
            if (!pattern) return
            void addAllowlist(newTool.trim() || '*', pattern)
            setNewPattern('')
          }}
          disabled={!newPattern.trim()}
          className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-gray-200 bg-sidebar px-3 text-label font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40 dark:border-white/10 dark:bg-white/5"
        >
          <AppIcon name="add" size={14} />
          <span>添加</span>
        </button>
      </div>
    </div>
  )
}
