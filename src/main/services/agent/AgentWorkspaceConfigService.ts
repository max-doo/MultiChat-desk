import { randomUUID } from 'crypto'
import { existsSync } from 'fs'
import { mkdir, readFile, rename, unlink, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'
import type { AgentGlobalMemoryEntry } from '../../../shared/types/agentRuntime'
import { AgentResourceLoader, type AgentResourceLoaderOptions } from '../AgentResourceLoader'
import {
  globalMemoryOps,
  parseGlobalMemory,
  renderGlobalMemory,
  rejectIfSecret,
  requireSlug
} from '../memoryStore'

export type SkillSource = 'bundled' | 'default' | 'extra' | 'project' | 'other'

export interface SkillListItem {
  name: string
  description: string
  filePath: string
  baseDir: string
  disableModelInvocation: boolean
  source: SkillSource
  enabled: boolean
}

export interface ResourceLoaderLike {
  reload(): Promise<void>
  getSkills(): {
    skills: Array<{
      name: string
      description: string
      filePath: string
      baseDir: string
      disableModelInvocation: boolean
    }>
  }
}

export interface AgentWorkspaceConfigServiceDeps {
  store: { get: (key: string) => unknown; set: (key: string, value: unknown) => void }
  agentDir: string
  skillDirCandidates: string[]
  /** 默认工作区 cwd（生产传入首个活跃会话 cwd ?? process.cwd()）。 */
  getFallbackCwd: () => string
  /** 注入随包 skill 根目录（避免静态依赖顶层导入 electron 的 bundledSkills.ts）。 */
  getBundledSkillsRoot: () => string | null
  createResourceLoader?: (options: AgentResourceLoaderOptions) => ResourceLoaderLike
}

/**
 * Agent 工作区配置管理：Skills 列表与启停/附加目录、全局规则 AGENTS.md、全局记忆 MEMORY.md。
 * 零 Electron 静态依赖，支持在 Node Vitest 下直接运行单测。
 */
export class AgentWorkspaceConfigService {
  constructor(private readonly deps: AgentWorkspaceConfigServiceDeps) {}

  /**
   * List Agent Skills discoverable from a workspace — SKILL.md packages in
   * `skills/`, `.agents/skills`, `.claude/skills` and the agent dir's global
   * skills. Loads a throwaway resource loader per call so it always reflects
   * the on-disk state, not a stale session snapshot.
   */
  public async listSkills(cwd?: string): Promise<SkillListItem[]> {
    const resolvedCwd = cwd && cwd.trim() ? cwd.trim() : this.deps.getFallbackCwd()
    // 管理视图需要看到被禁用的条目，因此这里不过滤 disabledSkillNames；
    // 启用状态由返回结构里的 enabled 字段表达。
    const createLoader =
      this.deps.createResourceLoader ?? ((options) => new AgentResourceLoader(options))
    const loader = createLoader({
      cwd: resolvedCwd,
      agentDir: this.deps.agentDir,
      extraSkillDirs: this.resolveSkillDirs()
    })
    try {
      await loader.reload()
    } catch {
      return []
    }
    const disabled = new Set(this.getDisabledSkills())
    const bundledRoot = this.deps.getBundledSkillsRoot()
    return loader.getSkills().skills.map((s) => ({
      name: s.name,
      description: s.description,
      filePath: s.filePath,
      baseDir: s.baseDir,
      disableModelInvocation: s.disableModelInvocation,
      source: this.classifySkillSource(s.filePath, bundledRoot),
      enabled: !disabled.has(s.name)
    }))
  }

  /**
   * skill 来源归类，供设置页分组展示。优先按已知根目录前缀判断：
   * 随包内置 > 默认用户目录 > 用户勾选的附加目录 > 项目内（cwd 之下）> 其他。
   * Windows 下路径比较忽略大小写。
   */
  public classifySkillSource(filePath: string, bundledRoot: string | null): SkillSource {
    const within = (root: string): boolean => {
      const normRoot = resolve(root).replace(/[/\\]+$/, '').toLowerCase() + '\\'
      const normPath = resolve(filePath).toLowerCase()
      return normPath.startsWith(normRoot)
    }
    if (bundledRoot && within(bundledRoot)) return 'bundled'
    if (within(join(this.deps.agentDir, 'skills'))) return 'default'
    if (this.getExtraSkillDirs().some((dir) => within(dir))) return 'extra'
    const activeCwd = this.deps.getFallbackCwd()
    if (within(activeCwd)) return 'project'
    return 'other'
  }

  public getDisabledSkills(): string[] {
    const list = this.deps.store.get('agent_disabled_skills')
    return Array.isArray(list) ? (list as string[]) : []
  }

  public setSkillDisabled(name: string, disabled: boolean): void {
    const skillName = name.trim()
    if (!skillName) return
    const current = new Set(this.getDisabledSkills())
    if (disabled) current.add(skillName)
    else current.delete(skillName)
    this.deps.store.set('agent_disabled_skills', Array.from(current))
  }

  public getSkillDirCandidates(): Array<{ path: string; exists: boolean; isDefault: boolean }> {
    return this.deps.skillDirCandidates.map((path, i) => ({
      path,
      exists: existsSync(path),
      isDefault: i === 0
    }))
  }

  public getExtraSkillDirs(): string[] {
    const list = this.deps.store.get('agent_extra_skill_dirs')
    return Array.isArray(list) ? (list as string[]) : []
  }

  /**
   * 会话创建传给资源加载器的完整 skill 目录序列。
   * 用户自定义附加目录在前、随包目录在后——内核按序列"先扫描者获胜"去重，
   * 因此同名 skill 用户版本天然压过随包版本，这也是推荐的定制路径。
   * 所有 AgentResourceLoader 构造点（newSession/resumeSession/forkSessionAtLeaf/
   * listSkills）必须统一走这里，漏掉任何一处都会让对应会话丢失随包 skill。
   */
  public resolveSkillDirs(): string[] {
    const dirs = [...this.getExtraSkillDirs()]
    const bundled = this.deps.getBundledSkillsRoot()
    if (bundled) dirs.push(bundled)
    return dirs
  }

  public setExtraSkillDirs(dirs: string[]): void {
    const clean = dirs.map((d) => d.trim()).filter(Boolean)
    this.deps.store.set('agent_extra_skill_dirs', clean)
  }

  /** 全局规则文件路径：pi 内核按 agentDir 加载 AGENTS.md 注入所有会话 */
  public getGlobalRulesPath(): string {
    return join(this.deps.agentDir, 'AGENTS.md')
  }

  public async readGlobalRules(): Promise<{ path: string; content: string }> {
    const path = this.getGlobalRulesPath()
    try {
      return { path, content: await readFile(path, 'utf8') }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { path, content: '' }
      throw err
    }
  }

  public async writeGlobalRules(content: string): Promise<void> {
    const path = this.getGlobalRulesPath()
    await mkdir(dirname(path), { recursive: true })
    if (!content.trim()) {
      // 内容清空时删除文件而不是写空文件，保持目录语义干净；
      // 文件本身不存在时 unlink 失败可忽略。
      try {
        await unlink(path)
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
      }
      return
    }
    const tmpPath = `${path}.tmp-${process.pid}`
    await writeFile(tmpPath, content.replace(/\r\n/g, '\n'), 'utf8')
    await rename(tmpPath, path)
  }

  public async readGlobalMemory(): Promise<{
    path: string
    preamble: string
    entries: AgentGlobalMemoryEntry[]
  }> {
    const path = join(this.deps.agentDir, 'MEMORY.md')
    const content = await globalMemoryOps(path).read()
    return { path, ...parseGlobalMemory(content) }
  }

  public async writeGlobalMemory(input: {
    preamble: string
    entries: AgentGlobalMemoryEntry[]
  }): Promise<{ lines: number }> {
    const path = join(this.deps.agentDir, 'MEMORY.md')
    const now = new Date()
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const preamble = input.preamble.trim()
    const entries = input.entries.map((entry) => ({
      ...entry,
      key: entry.key.trim() || `user-${randomUUID()}`,
      date: entry.date.trim() || today,
      content: entry.content.trim()
    }))
    const keys = new Set<string>()
    for (const entry of entries) {
      requireSlug(entry.key, '全局记忆条目 Key')
      if (keys.has(entry.key)) throw new Error(`全局记忆条目 Key 重复：${entry.key}`)
      keys.add(entry.key)
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(entry.date) ||
        Number.isNaN(new Date(`${entry.date}T00:00:00`).getTime())
      ) {
        throw new Error(`全局记忆条目「${entry.key}」的日期格式必须是 YYYY-MM-DD。`)
      }
      rejectIfSecret(entry.content, `全局记忆条目「${entry.key}」`)
    }
    rejectIfSecret(preamble, '全局记忆开头内容')
    const content = renderGlobalMemory(preamble, entries)
    return globalMemoryOps(path).rewrite(content)
  }
}
