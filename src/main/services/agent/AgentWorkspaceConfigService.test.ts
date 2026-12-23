import { existsSync } from 'fs'
import { mkdtemp, readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentWorkspaceConfigService,
  type ResourceLoaderLike
} from './AgentWorkspaceConfigService'

function createFakeStore(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  return {
    get: (key: string) => data.get(key),
    set: (key: string, value: unknown) => {
      data.set(key, value)
    }
  }
}

describe('AgentWorkspaceConfigService', () => {
  let tempRoot: string
  let agentDir: string
  let bundledRoot: string
  let extraDir: string
  let projectDir: string

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'multideck-ws-config-'))
    agentDir = join(tempRoot, 'agent')
    bundledRoot = join(tempRoot, 'bundled-skills')
    extraDir = join(tempRoot, 'extra-skills')
    projectDir = join(tempRoot, 'project')
  })

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true })
  })

  function createService(opts?: {
    storeInitial?: Record<string, unknown>
    bundled?: string | null
    createResourceLoader?: () => ResourceLoaderLike
  }) {
    const store = createFakeStore(opts?.storeInitial)
    const service = new AgentWorkspaceConfigService({
      store,
      agentDir,
      skillDirCandidates: [join(agentDir, 'skills'), extraDir],
      getFallbackCwd: () => projectDir,
      getBundledSkillsRoot: () => (opts?.bundled === undefined ? bundledRoot : opts.bundled),
      createResourceLoader: opts?.createResourceLoader
    })
    return { service, store }
  }

  it('classifies all 5 skill sources with precedence (including Windows separators)', () => {
    const { service } = createService({
      storeInitial: { agent_extra_skill_dirs: [extraDir] }
    })

    expect(service.classifySkillSource(join(bundledRoot, 'docx', 'SKILL.md'), bundledRoot)).toBe('bundled')
    expect(service.classifySkillSource(join(agentDir, 'skills', 'custom', 'SKILL.md'), bundledRoot)).toBe('default')
    expect(service.classifySkillSource(join(extraDir, 'team', 'SKILL.md'), bundledRoot)).toBe('extra')
    expect(service.classifySkillSource(join(projectDir, '.agents', 'skills', 'repo', 'SKILL.md'), bundledRoot)).toBe('project')
    expect(service.classifySkillSource(join(tempRoot, 'elsewhere', 'SKILL.md'), bundledRoot)).toBe('other')
    // Bundled takes precedence even if bundledRoot equals default dir
    expect(service.classifySkillSource(join(agentDir, 'skills', 'x', 'SKILL.md'), join(agentDir, 'skills'))).toBe('bundled')
  })

  it('preserves setExtraSkillDirs trim+filter contract without deduplication', () => {
    const { service } = createService()
    service.setExtraSkillDirs(['  dirA  ', '', '   ', 'dirA', 'dirB'])
    expect(service.getExtraSkillDirs()).toEqual(['dirA', 'dirA', 'dirB'])
    expect(service.resolveSkillDirs()).toEqual(['dirA', 'dirA', 'dirB', bundledRoot])
  })

  it('toggles disabled skills idempotently and ignores blank names', () => {
    const { service } = createService()
    service.setSkillDisabled('   ', true)
    expect(service.getDisabledSkills()).toEqual([])

    service.setSkillDisabled(' docx ', true)
    service.setSkillDisabled('docx', true)
    expect(service.getDisabledSkills()).toEqual(['docx'])

    service.setSkillDisabled('docx', false)
    service.setSkillDisabled('docx', false)
    expect(service.getDisabledSkills()).toEqual([])
  })

  it('lists skills with all 7 fields and returns [] when loader reload throws', async () => {
    const okLoader: ResourceLoaderLike = {
      reload: vi.fn().mockResolvedValue(undefined),
      getSkills: () => ({
        skills: [
          {
            name: 'docx',
            description: 'Word docs',
            filePath: join(bundledRoot, 'docx', 'SKILL.md'),
            baseDir: join(bundledRoot, 'docx'),
            disableModelInvocation: false
          },
          {
            name: 'local',
            description: 'Local helper',
            filePath: join(projectDir, 'skills', 'local', 'SKILL.md'),
            baseDir: join(projectDir, 'skills', 'local'),
            disableModelInvocation: true
          }
        ]
      })
    }
    const { service } = createService({
      storeInitial: { agent_disabled_skills: ['docx'] },
      createResourceLoader: () => okLoader
    })
    const items = await service.listSkills()
    expect(items).toEqual([
      {
        name: 'docx',
        description: 'Word docs',
        filePath: join(bundledRoot, 'docx', 'SKILL.md'),
        baseDir: join(bundledRoot, 'docx'),
        disableModelInvocation: false,
        source: 'bundled',
        enabled: false
      },
      {
        name: 'local',
        description: 'Local helper',
        filePath: join(projectDir, 'skills', 'local', 'SKILL.md'),
        baseDir: join(projectDir, 'skills', 'local'),
        disableModelInvocation: true,
        source: 'project',
        enabled: true
      }
    ])

    const failing = createService({
      createResourceLoader: () => ({
        reload: vi.fn().mockRejectedValue(new Error('disk error')),
        getSkills: () => ({ skills: [] })
      })
    })
    expect(await failing.service.listSkills()).toEqual([])
  })

  it('reads/writes global rules with CRLF normalization, atomic rename, and blank unlink', async () => {
    const { service } = createService()
    const initial = await service.readGlobalRules()
    expect(initial).toEqual({ path: join(agentDir, 'AGENTS.md'), content: '' })

    await service.writeGlobalRules('line1\r\nline2\r\n')
    expect(await readFile(initial.path, 'utf8')).toBe('line1\nline2\n')
    expect(existsSync(`${initial.path}.tmp-${process.pid}`)).toBe(false)

    // Blank content deletes file
    await service.writeGlobalRules('   \n\t ')
    expect(existsSync(initial.path)).toBe(false)
    // Deleting again when missing is ignored
    await expect(service.writeGlobalRules('')).resolves.toBeUndefined()
  })

  it('validates global memory slugs, duplicate keys, dates, and blocks secrets', async () => {
    const { service } = createService()

    const saved = await service.writeGlobalMemory({
      preamble: 'Always respond concisely.',
      entries: [{ key: 'pref-lang', date: '2026-12-23', content: 'Prefer Chinese.' }]
    })
    expect(saved.lines).toBeGreaterThan(0)
    const loaded = await service.readGlobalMemory()
    expect(loaded.preamble).toBe('Always respond concisely.')
    expect(loaded.entries).toEqual([
      { key: 'pref-lang', date: '2026-12-23', content: 'Prefer Chinese.' }
    ])

    await expect(
      service.writeGlobalMemory({
        preamble: '',
        entries: [{ key: 'Bad Key!', date: '2026-12-23', content: 'x' }]
      })
    ).rejects.toThrow()

    await expect(
      service.writeGlobalMemory({
        preamble: '',
        entries: [
          { key: 'dup-key', date: '2026-12-23', content: 'a' },
          { key: 'dup-key', date: '2026-12-23', content: 'b' }
        ]
      })
    ).rejects.toThrow(/重复/)

    await expect(
      service.writeGlobalMemory({
        preamble: '',
        entries: [{ key: 'bad-date', date: '2026-13-45', content: 'a' }]
      })
    ).rejects.toThrow(/日期格式/)

    await expect(
      service.writeGlobalMemory({
        preamble: '',
        entries: [{ key: 'secret-entry', date: '2026-12-23', content: 'sk-1234567890abcdefghijklmnop' }]
      })
    ).rejects.toThrow()
  })
})
