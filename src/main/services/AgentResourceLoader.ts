import { existsSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import type {
  DefaultResourceLoader as DefaultResourceLoaderType,
  ResourceLoader,
  Skill,
  ResourceDiagnostic,
  InlineExtension
} from '@earendil-works/pi-coding-agent'
import { stripMemoryIndexRegion } from './memoryStore'

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

export interface AgentResourceLoaderOptions {
  cwd: string
  agentDir?: string
  appendSystemPrompt?: string[]
  extraSkillDirs?: string[]
  extensionFactories?: InlineExtension[]
  /** 用户禁用的 skill 名称列表：命中后在加载结果中整体剔除，prompt 与显式调用均不可见 */
  disabledSkillNames?: string[]
  /** 原生注入前剥离 AGENTS.md 的 multideck:memory-index 标记区。
   *  索引是会话内需保持新鲜的动态内容，走隐藏消息通道注入；
   *  原生链一旦冻结进 system prompt 就失去意义且双倍占上下文。 */
  stripMemoryIndex?: boolean
}

export class AgentResourceLoader {
  private loader: DefaultResourceLoaderType | null = null
  readonly cwd: string
  readonly agentDir: string

  constructor(options: AgentResourceLoaderOptions) {
    this.cwd = options.cwd
    this.agentDir = options.agentDir ?? join(homedir(), '.pi', 'agent')
    this.appendSystemPromptExtra = options.appendSystemPrompt ?? []
    this.extraSkillDirs = options.extraSkillDirs ?? []
    this.extensionFactories = options.extensionFactories ?? []
    this.disabledSkillNames = new Set(options.disabledSkillNames ?? [])
    this.stripMemoryIndexEnabled = options.stripMemoryIndex === true
  }

  private appendSystemPromptExtra: string[]
  private extraSkillDirs: string[]
  private extensionFactories: InlineExtension[]
  private disabledSkillNames: Set<string>
  private stripMemoryIndexEnabled: boolean

  private async ensureLoader(): Promise<DefaultResourceLoaderType> {
    if (this.loader) return this.loader

    const { DefaultResourceLoader } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
      '@earendil-works/pi-coding-agent'
    )

    const additionalSkillPaths: string[] = this.extraSkillDirs.filter((dir) => existsSync(dir))
    const disabledSkillNames = this.disabledSkillNames

    this.loader = new DefaultResourceLoader({
      cwd: this.cwd,
      agentDir: this.agentDir,
      additionalSkillPaths: additionalSkillPaths.length > 0 ? additionalSkillPaths : undefined,
      extensionFactories: this.extensionFactories.length > 0 ? this.extensionFactories : undefined,
      skillsOverride: disabledSkillNames.size
        ? (base) => ({
            skills: base.skills.filter((skill) => !disabledSkillNames.has(skill.name)),
            diagnostics: base.diagnostics
          })
        : undefined,
      appendSystemPromptOverride: this.appendSystemPromptExtra.length
        ? (base: string[]) => [...base, ...this.appendSystemPromptExtra]
        : undefined,
      agentsFilesOverride: this.stripMemoryIndexEnabled
        ? (base: { agentsFiles: Array<{ path: string; content: string }> }) => ({
            agentsFiles: base.agentsFiles.map((file) => ({
              path: file.path,
              content: stripMemoryIndexRegion(file.content)
            }))
          })
        : undefined
    })

    return this.loader
  }

  public async reload(): Promise<void> {
    const loader = await this.ensureLoader()
    await loader.reload()
  }

  public getRawLoader(): ResourceLoader {
    if (!this.loader) {
      throw new Error('AgentResourceLoader not initialized. Call reload() first.')
    }
    return this.loader
  }

  public getAgentsFiles(): Array<{ path: string; content: string }> {
    if (!this.loader) return []
    const res = this.loader.getAgentsFiles()
    return res.agentsFiles ?? []
  }

  public getSkills(): { skills: Skill[]; diagnostics: ResourceDiagnostic[] } {
    if (!this.loader) return { skills: [], diagnostics: [] }
    return this.loader.getSkills()
  }

  public getSystemPrompt(): string | undefined {
    return this.loader?.getSystemPrompt()
  }

  public getAppendSystemPrompt(): string[] {
    return this.loader?.getAppendSystemPrompt() ?? []
  }
}
