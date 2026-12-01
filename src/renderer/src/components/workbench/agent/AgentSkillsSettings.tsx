import { useEffect, useState } from 'react'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import type { AgentIpcApi, AgentSkill } from '../../../types/agent'
import { AppIcon } from '../../icons/AppIcon'
import { Button, WORKBENCH_INPUT_CLASS } from '../../ui/FormControls'
import { AgentGlobalRulesSettings } from './AgentGlobalRulesSettings'

function getAgentApi(): AgentIpcApi {
  return window.api as unknown as AgentIpcApi
}

const TOOL_OPTIONS = [
  { value: '*', label: '所有工具' },
  { value: 'bash', label: 'bash' },
  { value: 'powershell', label: 'powershell' },
  { value: 'read', label: 'read' },
  { value: 'write', label: 'write' },
  { value: 'edit', label: 'edit' }
]

const INPUT_CLASS = `${WORKBENCH_INPUT_CLASS} text-label`

const SOURCE_GROUP_ORDER: Array<{ source: AgentSkill['source']; label: string }> = [
  { source: 'default', label: '用户目录' },
  { source: 'extra', label: '附加目录' },
  { source: 'bundled', label: '随包内置' },
  { source: 'project', label: '项目内' },
  { source: 'other', label: '其他' }
]

export function AgentSkillsSettings({ compact = false }: { compact?: boolean } = {}): JSX.Element {
  const agentConfig = useAgentSessionStore((s) => s.agentConfig)
  const fetchConfig = useAgentSessionStore((s) => s.fetchConfig)
  const setSkillDirs = useAgentSessionStore((s) => s.setSkillDirs)
  const setSkillEnabled = useAgentSessionStore((s) => s.setSkillEnabled)
  const addAllowlist = useAgentSessionStore((s) => s.addAllowlist)
  const removeAllowlist = useAgentSessionStore((s) => s.removeAllowlist)

  const [extraDirs, setExtraDirs] = useState<string[]>([])
  const [newDir, setNewDir] = useState('')
  const [newTool, setNewTool] = useState('*')
  const [newPattern, setNewPattern] = useState('')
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
  const allowlist = agentConfig?.allowlist ?? []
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
    <div className="space-y-5 text-label">
      <div>
        <div className="mb-2 flex items-center gap-2 text-body font-medium text-text-primary">
          <AppIcon name="folder_open" size={16} className="text-primary" />
          <span>全局 Skills 目录</span>
        </div>
        <div
          className={`overflow-hidden rounded-lg border border-white/70 bg-white/55 divide-y divide-black/[0.05] dark:border-white/10 dark:bg-white/5 dark:divide-white/10 ${
            compact ? 'max-h-40 overflow-y-auto' : ''
          }`}
        >
          {agentConfig?.bundledSkillDir && (
            <div className="flex items-center gap-2.5 px-3 py-2">
              <AppIcon name="inventory_2" size={14} className="shrink-0 text-text-secondary" />
              <span className="truncate font-mono text-label text-text-primary" title={agentConfig.bundledSkillDir}>
                {agentConfig.bundledSkillDir}
              </span>
              <span className="ml-auto shrink-0 rounded bg-black/5 px-1.5 py-0.5 text-tiny font-medium text-text-secondary dark:bg-white/10">
                随包内置
              </span>
            </div>
          )}
          {candidates.map((candidate) => {
            const checked = candidate.isDefault || extraDirs.includes(candidate.path)
            return (
              <label
                key={candidate.path}
                className="flex cursor-pointer items-center gap-2.5 px-3 py-2 transition-colors hover:bg-white/80 dark:hover:bg-white/10"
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
                <span className="truncate font-mono text-label text-text-primary" title={candidate.path}>
                  {candidate.path}
                </span>
                {candidate.isDefault && (
                  <span className="ml-auto shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-tiny font-medium text-primary">
                    默认
                  </span>
                )}
                {!candidate.isDefault && !candidate.exists && (
                  <span className="ml-auto shrink-0 text-tiny text-text-secondary/70">未创建</span>
                )}
              </label>
            )
          })}
        </div>
        <div className="mt-1.5 px-1 text-caption text-text-secondary/80">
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
            className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-gray-200 bg-sidebar px-3 text-label font-medium text-text-primary transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-40 dark:border-white/10 dark:bg-white/5"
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
                className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-primary/20 bg-primary/5 px-2.5 py-1"
              >
                <span className="truncate font-mono text-caption text-text-primary" title={dir}>
                  {dir}
                </span>
                <button
                  type="button"
                  onClick={() => setExtraDirs((prev) => prev.filter((item) => item !== dir))}
                  className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-text-secondary transition-colors hover:bg-rose-500/10 hover:text-rose-500"
                  title="移除"
                >
                  <AppIcon name="close" size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-black/[0.05] pt-4 dark:border-white/10">
        <div className="mb-2 flex items-center gap-2 text-body font-medium text-text-primary">
          <AppIcon name="checklist" size={16} className="text-primary" />
          <span>Skills</span>
        </div>
        {skillsLoading ? (
          <div className="px-1 py-2 text-caption text-text-secondary">加载中…</div>
        ) : skillGroups.length === 0 ? (
          <div className="px-1 py-2 text-caption text-text-secondary">未发现可用的 skill</div>
        ) : (
          <div
            className={`overflow-hidden rounded-lg border border-white/70 bg-white/55 dark:border-white/10 dark:bg-white/5 ${
              compact ? 'max-h-56 overflow-y-auto' : ''
            }`}
          >
            {skillGroups.map((group) => (
              <div key={group.source}>
                <div className="bg-black/[0.03] px-3 py-1 text-tiny font-medium text-text-secondary dark:bg-white/[0.06]">
                  {group.label}
                </div>
                <div className="divide-y divide-black/[0.05] dark:divide-white/10">
                  {group.skills.map((skill) => (
                    <div key={skill.filePath} className="flex items-center gap-2.5 px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-label font-medium text-text-primary">{skill.name}</span>
                          {skill.disableModelInvocation && (
                            <span className="shrink-0 rounded bg-black/5 px-1.5 py-0.5 text-tiny text-text-secondary dark:bg-white/10">
                              仅手动调用
                            </span>
                          )}
                        </div>
                        {skill.description && (
                          <div className="truncate text-caption text-text-secondary" title={skill.description}>
                            {skill.description}
                          </div>
                        )}
                        <div className="truncate font-mono text-tiny text-text-secondary/60" title={skill.filePath}>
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
                        <div className="h-5 w-9 rounded-full bg-gray-200 transition-all after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:border after:border-gray-300 after:bg-white after:transition-all after:content-[''] peer-checked:bg-primary peer-checked:after:translate-x-full peer-checked:after:border-white peer-disabled:opacity-50 dark:bg-gray-700" />
                      </label>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="mt-1.5 px-1 text-caption text-text-secondary/80">
          停用后新会话不再加载该 skill，进行中的会话不受影响
        </div>
      </div>

      <div className="border-t border-black/[0.05] pt-4 dark:border-white/10">
        <div className="mb-2 text-body font-medium text-text-primary">命令放行名单</div>
        {allowlist.length > 0 && (
          <div
            className={`mb-2 overflow-hidden rounded-lg border border-white/70 bg-white/55 divide-y divide-black/[0.05] dark:border-white/10 dark:bg-white/5 dark:divide-white/10 ${
              compact ? 'max-h-32 overflow-y-auto' : ''
            }`}
          >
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

      <div className="border-t border-black/[0.05] pt-4 dark:border-white/10">
        <AgentGlobalRulesSettings compact={compact} />
      </div>
    </div>
  )
}
