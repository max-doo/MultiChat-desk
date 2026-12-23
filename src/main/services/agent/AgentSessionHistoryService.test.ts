import { mkdtemp, rm, utimes, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentSessionHistoryService,
  type HistoryActiveSessionHandle,
  type HistorySessionManagerLike
} from './AgentSessionHistoryService'
import {
  FORK_ORIGIN_CUSTOM_TYPE,
  USER_RAW_INPUT_CUSTOM_TYPE,
  WORKER_ORIGIN_CUSTOM_TYPE,
  collapseExpandedSkillBlocks
} from './sessionFormat'

function jsonl(entries: Array<Record<string, unknown>>): string {
  return entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
}

describe('AgentSessionHistoryService', () => {
  let sessionsDir: string

  beforeEach(async () => {
    sessionsDir = await mkdtemp(join(tmpdir(), 'multideck-history-'))
  })

  afterEach(async () => {
    await rm(sessionsDir, { recursive: true, force: true })
  })

  function createHarness(opts?: {
    active?: Map<string, HistoryActiveSessionHandle>
    workerHidden?: boolean
    pendingCounts?: Record<string, number>
    pinned?: string[]
    nextModels?: Record<string, { modelId: string }>
    diskManagers?: Record<string, HistorySessionManagerLike>
  }) {
    const active = opts?.active ?? new Map<string, HistoryActiveSessionHandle>()
    const service = new AgentSessionHistoryService({
      sessionsDir,
      getPi: async () => ({
        SessionManager: {
          open: (filePath: string) => {
            const mgr = opts?.diskManagers?.[filePath]
            if (!mgr) throw new Error(`unexpected open ${filePath}`)
            return mgr
          }
        }
      }),
      getActiveSession: (id) => active.get(id),
      listActiveSessions: () => active.entries(),
      getWorkerSessionsHidden: () => opts?.workerHidden ?? true,
      getPendingApprovalCount: (id) => opts?.pendingCounts?.[id] ?? 0,
      readHistoryPinnedSessionIds: () => new Set(opts?.pinned ?? []),
      readNextMessageModel: (id) => opts?.nextModels?.[id],
      extractUserText: (content) => (typeof content === 'string' ? content : ''),
      loadRawUserInputsFromSession: () => new Map()
    })
    return { service, active }
  }

  it('caches parsed disk metadata until mtime changes and invalidates cascading by sessionId/filePath', async () => {
    const fileA = join(sessionsDir, 'session-a.jsonl')
    await writeFile(
      fileA,
      jsonl([
        { type: 'session', id: 'sess-a', cwd: '/repo', timestamp: '2026-12-23T01:00:00Z' },
        { type: 'model_change', provider: 'openai', modelId: 'gpt-4o' },
        { type: 'message', id: 'm1', message: { role: 'user', content: 'first prompt', timestamp: 1000 } }
      ]),
      'utf8'
    )

    const { service } = createHarness()
    const parseSpy = vi.spyOn(service, 'parseDiskSessionFile')

    const list1 = await service.listSessions()
    expect(list1).toHaveLength(1)
    expect(list1[0]).toMatchObject({ id: 'sess-a', title: 'first prompt', model: 'openai/gpt-4o' })
    expect(parseSpy).toHaveBeenCalledTimes(1)

    // Second call hits cache without re-parsing
    await service.listSessions()
    expect(parseSpy).toHaveBeenCalledTimes(1)

    // Change content and bump mtime -> cache invalidates and re-parses
    await writeFile(
      fileA,
      jsonl([
        { type: 'session', id: 'sess-a', cwd: '/repo', timestamp: '2026-12-23T01:00:00Z' },
        { type: 'session_info', name: 'Renamed On Disk' },
        { type: 'message', id: 'm1', message: { role: 'user', content: 'first prompt', timestamp: 2000 } }
      ]),
      'utf8'
    )
    const future = new Date(Date.now() + 10_000)
    await utimes(fileA, future, future)

    const list2 = await service.listSessions()
    expect(list2[0].title).toBe('Renamed On Disk')
    expect(parseSpy).toHaveBeenCalledTimes(2)

    // findSessionFile hits cache, then invalidateSessionCache({ sessionId }) cascades to meta cache
    expect(await service.findSessionFile('sess-a')).toBe(fileA)
    service.invalidateSessionCache({ sessionId: 'sess-a' })
    await service.listSessions()
    expect(parseSpy).toHaveBeenCalledTimes(3)

    // invalidateSessionCache({ filePath }) invalidates meta cache directly
    service.invalidateSessionCache({ filePath: fileA })
    await service.listSessions()
    expect(parseSpy).toHaveBeenCalledTimes(4)
  })

  it('filters worker sessions when hidden and resolves fork origin metadata', async () => {
    const parentPath = join(sessionsDir, 'parent.jsonl')
    const forkPath = join(sessionsDir, 'fork.jsonl')
    const workerPath = join(sessionsDir, 'worker.jsonl')

    await writeFile(
      parentPath,
      jsonl([
        { type: 'session', id: 'parent-1', cwd: '/repo', timestamp: '2026-12-23T01:00:00Z' },
        { type: 'session_info', name: 'Parent Title' },
        { type: 'message', id: 'p1', message: { role: 'user', content: 'hello parent', timestamp: 1000 } }
      ]),
      'utf8'
    )
    await writeFile(
      forkPath,
      jsonl([
        { type: 'session', id: 'fork-1', cwd: '/repo', timestamp: '2026-12-23T01:05:00Z', parentSession: parentPath },
        { type: 'custom', id: 'fk1', customType: FORK_ORIGIN_CUSTOM_TYPE, data: { parentSessionId: 'parent-1', parentSessionTitle: 'Old Title' } },
        { type: 'message', id: 'f1', message: { role: 'user', content: 'expanded', timestamp: 2000 } },
        { type: 'custom', id: 'raw1', customType: USER_RAW_INPUT_CUSTOM_TYPE, data: { entryId: 'f1', rawText: 'raw fork prompt' } }
      ]),
      'utf8'
    )
    await writeFile(
      workerPath,
      jsonl([
        { type: 'session', id: 'worker-1', cwd: '/repo', timestamp: '2026-12-23T01:06:00Z' },
        { type: 'custom', id: 'wk1', customType: WORKER_ORIGIN_CUSTOM_TYPE, data: { workerId: 'w1' } },
        { type: 'message', id: 'wmsg', message: { role: 'user', content: 'worker internal', timestamp: 3000 } }
      ]),
      'utf8'
    )

    const { service } = createHarness({ workerHidden: true })
    const sessions = await service.listSessions()
    expect(sessions.map((s) => s.id)).toEqual(['fork-1', 'parent-1'])
    expect(sessions[0]).toMatchObject({
      parentSessionId: 'parent-1',
      parentSessionTitle: 'Parent Title',
      firstBranchMessage: 'raw fork prompt'
    })

    const workerMgr: HistorySessionManagerLike = {
      getSessionName: () => undefined,
      getSessionFile: () => workerPath,
      getHeader: () => ({}),
      getBranch: () => [{ id: 'wk1', type: 'custom', customType: WORKER_ORIGIN_CUSTOM_TYPE }],
      getEntries: () => [],
      buildContextEntries: () => [],
      appendSessionInfo: vi.fn()
    }
    expect(service.inspectWorkerOriginState(workerMgr)).toBe(true)

    const forkMgr: HistorySessionManagerLike = {
      getSessionName: () => undefined,
      getSessionFile: () => forkPath,
      getHeader: () => ({ parentSession: parentPath }),
      getBranch: () => [
        { id: 'fk1', type: 'custom', customType: FORK_ORIGIN_CUSTOM_TYPE, data: { parentSessionId: 'parent-1' } }
      ],
      getEntries: () => [],
      buildContextEntries: () => [
        { id: 'p1', type: 'message', message: { role: 'user', content: 'q' } },
        { id: 'p2', type: 'message', message: { role: 'assistant', content: 'a' } },
        { id: 'fk1', type: 'custom', customType: FORK_ORIGIN_CUSTOM_TYPE }
      ],
      appendSessionInfo: vi.fn()
    }
    const origin = await service.resolveForkOrigin(forkMgr)
    expect(origin).toEqual({
      parentSessionId: 'parent-1',
      parentSessionTitle: 'Parent Title',
      inheritedMessageCount: 2,
      parentExists: true
    })
  })

  it('rejects blank rename and writes offline rename via SessionManager', async () => {
    const filePath = join(sessionsDir, 'off-1.jsonl')
    await writeFile(
      filePath,
      jsonl([{ type: 'session', id: 'off-1', cwd: '/repo' }]),
      'utf8'
    )
    const appendSessionInfo = vi.fn()
    const mgr: HistorySessionManagerLike = {
      getSessionName: () => undefined,
      getSessionFile: () => filePath,
      getHeader: () => ({}),
      getBranch: () => [],
      getEntries: () => [],
      buildContextEntries: () => [],
      appendSessionInfo
    }
    const { service } = createHarness({ diskManagers: { [filePath]: mgr } })

    await expect(service.renameSession('off-1', '  \r\n  ')).rejects.toThrow(/不能为空/)
    await service.renameSession('off-1', 'Line1\nLine2')
    expect(appendSessionInfo).toHaveBeenCalledWith('Line1 Line2')
  })

  it('builds export transcript collapsing expanded skill blocks and keeping only final assistant answer per turn', () => {
    const expanded =
      '<skill name="pdf" location="/x/SKILL.md">\nReferences are relative to /x.\n\nBODY\n</skill>\n\nsummarize this'
    expect(collapseExpandedSkillBlocks(expanded)).toBe('/skill:pdf summarize this')

    const { service } = createHarness()
    const out = service.buildExportTranscript('Demo', [
      { id: 'u1', type: 'message', message: { role: 'user', content: expanded } },
      { id: 'a1', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'thinking step' }] } },
      { id: 'a2', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'final result' }] } }
    ])
    expect(out).toContain('<conversation title="Demo">')
    expect(out).toContain('<user_query>\n/skill:pdf summarize this\n</user_query>')
    expect(out).not.toContain('thinking step')
    expect(out).toContain('<assistant_final_answer>\nfinal result\n</assistant_final_answer>')
  })

  it('preserves pendingApprovalCount >= 2 and lets readNextMessageModel override active.modelId in listSessions', async () => {
    const liveActive: HistoryActiveSessionHandle = {
      session: {
        sessionManager: {
          getSessionName: () => 'Live Session',
          getSessionFile: () => undefined,
          getHeader: () => ({}),
          getBranch: () => [],
          getEntries: () => [],
          buildContextEntries: () => [],
          appendSessionInfo: vi.fn()
        },
        agent: { state: { messages: [{ role: 'user', content: 'hi' }] } },
        setSessionName: vi.fn()
      },
      cwd: '/repo',
      modelId: 'active-model-id',
      createdAt: 100,
      updatedAt: 200,
      isRunning: true
    }

    const { service } = createHarness({
      active: new Map([['live-1', liveActive]]),
      pendingCounts: { 'live-1': 3 },
      nextModels: { 'live-1': { modelId: 'queued-next-model' } },
      pinned: ['live-1']
    })

    const sessions = await service.listSessions()
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({
      id: 'live-1',
      title: 'Live Session',
      model: 'queued-next-model',
      pendingApprovalCount: 3,
      pinned: true,
      isRunning: true
    })
  })
})
