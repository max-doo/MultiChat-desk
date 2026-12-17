import { useEffect, useState } from 'react'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import type { AgentIpcApi, AgentSkill } from '../../../types/agent'
import { AppIcon } from '../../icons/AppIcon'
import { Button, WORKBENCH_INPUT_CLASS } from '../../ui/FormControls'

function getAgentApi(): AgentIpcApi {
  return window.api as unknown as AgentIpcApi
}

const INPUT_CLASS = `${WORKBENCH_INPUT_CLASS} text-label`

const SOURCE_GROUP_ORDER: Array<{ source: AgentSkill['source']; label: string }> = [
  { source: 'default', label: '用户目录' },
  { source: 'extra', label: '附加目录' },
  { source: 'bundled', label: '随包内置' },
  { source: 'project', label: '项目内' },
  { source: 'other', label: '其他' }
]

interface AgentSkillsSettingsProps {
  compact?: boolean
}

export function AgentSkillsSettings({ compact = false }: AgentSkillsSettingsProps): JSX.Element {
  const agentConfig = useAgentSessionStore((s) => s.agentConfig)
  const fetchConfig = useAgentSessionStore((s) => s.fetchConfig)
  const setSkillDirs = useAgentSessionStore((s) => s.setSkillDirs)
  const setSkillEnabled = useAgentSessionStore((s) => s.setSkillEnabled)

  const [extraDirs, setExtraDirs] = useState<string[]>([])
  const [newDir, setNewDir] = useState('')
  const [savingDirs, setSavingDirs] = useState(false)
  const [globalSkills, setGlobalSkills] = useState<AgentSkill[]>([])
  const [skillsLoading, setSkillsLoading] = useState(true)
  const [skillToggleBusy, setSkillToggleBusy] = useState<string | null>(null)

  useEffect(() => {
    void fetchConfig()
  }, [fetchConfig])

  useEffect(() => {
    if (agentConfig) setExtraDirs(agentConfig.extraSkillDirs)
  }, [agentConfig])

  // 全局管理视图：以 agentDir 为扫描上下文，只聚合用户/附加/随包三类来源，
  // 避免把宿主进程 cwd 的项目内 skill 混进全局管理列表。
  const refetchGlobalSkills = async (agentDir: string): Promise<void> => {
    try {
      const res = await getAgentApi().agentListSkills(agentDir)
      if (res.success && res.data) setGlobalSkills(res.data)
    } catch {
      // 列表加载失败时保持空态，目录与权限管理不受影响
    }
  }

  const agentDir = agentConfig?.agentDir
  useEffect(() => {
    if (!agentDir) return
    let cancelled = false
    setSkillsLoading(true)
    void (async () => {
      try {
        const res = await getAgentApi().agentListSkills(agentDir)
        if (!cancelled && res.success && res.data) setGlobalSkills(res.data)
      } catch {
        // 列表加载失败时保持空态
      } finally {
        if (!cancelled) setSkillsLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [agentDir])

  const handleToggleSkill = async (skill: AgentSkill, enabled: boolean): Promise<void> => {
    setSkillToggleBusy(skill.name)
    await setSkillEnabled(skill.name, enabled)
    if (agentDir) await refetchGlobalSkills(agentDir)
    setSkillToggleBusy(null)
  }

  const skillGroups = SOURCE_GROUP_ORDER.map((group) => ({
    ...group,
    skills: globalSkills.filter((skill) => skill.source === group.source)
  })).filter((group) => group.skills.length > 0)

  const candidates = agentConfig?.skillDirCandidates ?? []
  const customDirs = extraDirs.filter((dir) => !candidates.some((candidate) => candidate.path === dir))
  const dirty =
    agentConfig !== null &&
    (extraDirs.length !== agentConfig.extraSkillDirs.length ||
      extraDirs.some((dir) => !agentConfig.extraSkillDirs.includes(dir)))

  const handleSaveDirs = async (): Promise<void> => {
    setSavingDirs(true)
    await setSkillDirs(extraDirs)
    setSavingDirs(false)
  }

  return (
    <div className="space-y-4 rounded-xl glass-panel p-4 text-label">
      <div>
        <div className="mb-2 flex items-center gap-2 text-body font-medium text-fg-primary">
          <AppIcon name="folder_open" size={16} className="text-primary" />
          <span>目录</span>
        </div>
        <div
          className={`overflow-hidden rounded-lg border border-border-subtle bg-surface-panel divide-y divide-border-subtle ${
            compact ? 'max-h-40 overflow-y-auto' : ''
          }`}
        >
          {agentConfig?.bundledSkillDir && (
            <div className="flex items-center gap-2.5 px-3 py-2">
              <AppIcon name="inventory_2" size={14} className="shrink-0 text-fg-muted" />
              <span className="truncate font-mono text-label text-fg-primary" title={agentConfig.bundledSkillDir}>
                {agentConfig.bundledSkillDir}
              </span>
              <span className="ml-auto shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-tiny font-medium text-fg-muted">
                随包内置
              </span>
            </div>
          )}
          {candidates.map((candidate) => {
            const checked = candidate.isDefault || extraDirs.includes(candidate.path)
            return (
              <label
                key={candidate.path}
                className="flex cursor-pointer items-center gap-2.5 px-3 py-2 transition-colors hover:bg-surface-hover"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={candidate.isDefault}
                  onChange={(e) => {
                    setExtraDirs((prev) =>
                      e.target.checked ? [...prev, candidate.path] : prev.filter((dir) => dir !== candidate.path)
                    )
                  }}
                  className="rounded accent-primary"
                />
                <span className="truncate font-mono text-label text-fg-primary" title={candidate.path}>
                  {candidate.path}
                </span>
                {candidate.isDefault && (
                  <span className="ml-auto shrink-0 rounded bg-primary-fill/10 px-1.5 py-0.5 text-tiny font-medium text-primary">
                    默认
                  </span>
                )}
                {!candidate.isDefault && !candidate.exists && (
                  <span className="ml-auto shrink-0 text-tiny text-fg-muted/70">未创建</span>
                )}
              </label>
            )
          })}
        </div>
        <div className="mt-1.5 px-1 text-caption text-fg-muted/80">
          同名 skill 时，用户目录中的版本优先于随包内置版本
        </div>
        <div className="mt-2 flex items-center gap-2">
          <input
            type="text"
            value={newDir}
            onChange={(e) => setNewDir(e.target.value)}
            placeholder="添加自定义绝对路径"
            className={`min-w-0 flex-1 font-mono ${INPUT_CLASS}`}
          />
          <button
            type="button"
            onClick={() => {
              const dir = newDir.trim()
              if (dir && !extraDirs.includes(dir)) setExtraDirs((prev) => [...prev, dir])
              setNewDir('')
            }}
            disabled={!newDir.trim()}
            className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-border-subtle bg-surface-subtle px-3 text-label font-medium text-fg-primary transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40"
          >
            <AppIcon name="add" size={14} />
            <span>添加</span>
          </button>
          {dirty && (
            <Button
              variant="primary"
              onClick={() => void handleSaveDirs()}
              disabled={savingDirs}
              className="shrink-0 px-3.5 text-label"
            >
              {savingDirs ? '保存中…' : '保存变更'}
            </Button>
          )}
        </div>
        {customDirs.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {customDirs.map((dir) => (
              <div
                key={dir}
                className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-primary/20 bg-primary-fill/5 px-2.5 py-1"
              >
                <span className="truncate font-mono text-caption text-fg-primary" title={dir}>
                  {dir}
                </span>
                <button
                  type="button"
                  onClick={() => setExtraDirs((prev) => prev.filter((item) => item !== dir))}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-danger/10 hover:text-danger"
                  title="移除"
                >
                  <AppIcon name="close" size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-border-subtle pt-4">
        <div className="mb-2 flex items-center gap-2 text-body font-medium text-fg-primary">
          <AppIcon name="checklist" size={16} className="text-primary" />
          <span>Skill 列表</span>
        </div>
        {skillsLoading ? (
          <div className="px-1 py-2 text-caption text-fg-muted">加载中…</div>
        ) : skillGroups.length === 0 ? (
          <div className="px-1 py-2 text-caption text-fg-muted">未发现可用的 skill</div>
        ) : (
          <div
            className={`overflow-hidden rounded-lg border border-border-subtle bg-surface-panel ${
              compact ? 'max-h-56 overflow-y-auto' : ''
            }`}
          >
            {skillGroups.map((group) => (
              <div key={group.source}>
                <div className="bg-surface-subtle px-3 py-1 text-tiny font-medium text-fg-muted">
                  {group.label}
                </div>
                <div className="divide-y divide-border-subtle">
                  {group.skills.map((skill) => (
                    <div key={skill.filePath} className="flex items-center gap-2.5 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-label font-medium text-fg-primary">{skill.name}</span>
                          {skill.disableModelInvocation && (
                            <span className="shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-tiny text-fg-muted">
                              仅手动调用
                            </span>
                          )}
                        </div>
                        {skill.description && (
                          <div className="truncate text-caption text-fg-muted" title={skill.description}>
                            {skill.description}
                          </div>
                        )}
                        <div className="truncate font-mono text-tiny text-fg-muted/60" title={skill.filePath}>
                          {skill.filePath}
                        </div>
                      </div>
                      <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                        <input
                          type="checkbox"
                          aria-label={`启用 ${skill.name}`}
                          checked={skill.enabled}
                          disabled={skillToggleBusy === skill.name}
                          onChange={(e) => void handleToggleSkill(skill, e.target.checked)}
                          className="peer sr-only"
                        />
                        <div className="h-5 w-9 rounded-full bg-surface-active transition-all after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:border after:border-border-strong after:bg-on-fill after:transition-all after:content-[''] peer-checked:bg-primary-fill peer-checked:after:translate-x-full peer-checked:after:border-on-fill peer-disabled:opacity-50" />
                      </label>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="mt-1.5 px-1 text-caption text-fg-muted/80">
          停用后新会话不再加载该 skill，进行中的会话不受影响
        </div>
      </div>
    </div>
  )
}
