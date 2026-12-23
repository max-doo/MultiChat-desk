// agent 域 IPC：Agent 会话生命周期/权限/供应商、MCP、终端。
import { ipcMain } from 'electron'
import type {
    AgentEditorContext,
    AgentGlobalMemoryEntry,
    AgentModelConnectivityTarget,
    AgentThinkingLevel
} from '../../shared/types/agentRuntime'
import type { TerminalCreateOptions } from '../../shared/types/terminal'
import { getBundledSkillsRoot } from '../services/bundledSkills'
import type { IpcContext } from './context'

export function registerAgentIpc(ctx: IpcContext): void {
    const { agentSessionService, terminalService } = ctx


ipcMain.handle('agent:prompt', async (_event, payload: { sessionId: string; prompt: string; attachments?: string[]; streamingBehavior?: 'steer' | 'followUp'; images?: Array<{ data: string; mimeType: string }>; editorContext?: AgentEditorContext }) => {
    try {
        await agentSessionService.prompt(payload.sessionId, payload.prompt, payload.attachments, payload.streamingBehavior, payload.images, payload.editorContext)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:abort', async (_event, payload: { sessionId: string }) => {
    try {
        await agentSessionService.abort(payload.sessionId)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:continue', async (_event, payload: { sessionId: string; editorContext?: AgentEditorContext }) => {
    try {
        await agentSessionService.continueSession(payload.sessionId, payload.editorContext)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:cancel-queued', async (_event, payload: { sessionId: string; kind: 'steer' | 'followUp'; index: number }) => {
    try {
        const data = await agentSessionService.cancelQueuedMessage(payload.sessionId, payload.kind, payload.index)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:new-session', async (_event, payload?: { cwd?: string; ownerId?: string; pinned?: boolean }) => {
    try {
        const data = await agentSessionService.newSession(payload?.cwd, {
            ownerId: typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined,
            pinned: payload?.pinned === true
        })
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:list-sessions', async () => {
    try {
        const data = await agentSessionService.listSessions()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:resume-session', async (_event, payload: { sessionId: string; ownerId?: string; pinned?: boolean }) => {
    try {
        const data = await agentSessionService.resumeSession(payload.sessionId, {
            ownerId: typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined,
            pinned: payload?.pinned === true
        })
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// pinned 会话：UI 挂载中的面板声明后不被 MAX_IDLE_ACTIVE_SESSIONS 空闲淘汰
ipcMain.handle('agent:pin-session', async (_event, payload: { sessionId: string; pinned?: boolean }) => {
    try {
        if (payload?.pinned === false) agentSessionService.unpinSession(payload.sessionId)
        else agentSessionService.pinSession(payload.sessionId)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:delete-session', async (_event, payload: { sessionId: string }) => {
    try {
        await agentSessionService.deleteSession(payload.sessionId)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:rename-session', async (_event, payload: { sessionId: string; name: string }) => {
    try {
        await agentSessionService.renameSession(payload.sessionId, payload.name)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:name-untitled-sessions', async (_event, payload?: { excludeSessionId?: string }) => {
    try {
        const excludeSessionId = typeof payload?.excludeSessionId === 'string' ? payload.excludeSessionId : undefined
        const data = await agentSessionService.nameUntitledSessions(excludeSessionId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:generate-session-title', async (_event, payload: { sessionId?: string }) => {
    try {
        const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
        if (!sessionId) throw new Error('会话 ID 不能为空')
        const title = await agentSessionService.generateSessionTitle(sessionId)
        return { success: true, data: { title } }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-session-pinned', async (_event, payload: { sessionId: string; pinned: boolean }) => {
    try {
        const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
        if (!sessionId) throw new Error('会话 ID 不能为空')
        agentSessionService.setSessionHistoryPinned(sessionId, payload?.pinned === true)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:rewind', async (_event, payload: { sessionId: string; entryId?: string; revertFiles?: boolean }) => {
    try {
        const data = await agentSessionService.rewindToUserMessage(payload.sessionId, {
            entryId: payload.entryId,
            revertFiles: payload.revertFiles
        })
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:fork-session', async (_event, payload: { sessionId: string; leafId?: string }) => {
    try {
        const data = await agentSessionService.forkSessionAtLeaf(payload.sessionId, payload.leafId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:list-branch-user-entries', async (_event, payload: { sessionId: string }) => {
    try {
        const data = agentSessionService.listBranchUserEntries(payload.sessionId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-session-export', async (_event, payload: { sessionId: string }) => {
    try {
        const data = await agentSessionService.getSessionExport(payload.sessionId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// Worker（子 Agent）通道族：委托 AgentSessionService 宿主方法，
// 未接线时统一返回 'worker service not wired'。
ipcMain.handle('agent:worker-list', async (_event, payload: { sessionId: string }) => {
    try {
        const data = await agentSessionService.workerList(payload.sessionId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:worker-transcript', async (_event, payload: { workerId: string }) => {
    try {
        const data = await agentSessionService.workerTranscript(payload.workerId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:worker-steer', async (_event, payload: { workerId: string; message: string; source?: 'user' }) => {
    try {
        await agentSessionService.workerSteer(payload.workerId, payload.message)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:worker-abort', async (_event, payload: { workerId: string }) => {
    try {
        await agentSessionService.workerAbort(payload.workerId)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:worker-resume', async (_event, payload: { workerId: string; prompt: string }) => {
    try {
        const data = await agentSessionService.workerResume(payload.workerId, payload.prompt)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:resolve-approval', async (_event, payload: { requestId: string; decision: 'allow' | 'always' | 'deny'; pattern?: string }) => {
    try {
        const resolved = agentSessionService.resolveApproval(payload.requestId, payload.decision, payload.pattern)
        return { success: resolved }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-pending-approvals', async (_event, payload?: { sessionId?: string }) => {
    try {
        const data = agentSessionService.getPendingApprovals(payload?.sessionId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-permission-mode', async (_event, payload: { sessionId: string; mode: 'default' | 'auto' | 'bypass' | 'full' | 'restricted' | 'readonly'; ownerId?: string }) => {
    try {
        agentSessionService.setPermissionMode(
            payload.sessionId,
            payload.mode,
            typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined
        )
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-permission-mode', async (_event, payload?: { sessionId?: string; ownerId?: string }) => {
    try {
        const data = agentSessionService.getPermissionMode(
            payload?.sessionId,
            typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined
        )
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-model', async (_event, payload: { sessionId: string; model: string; provider?: string; ownerId?: string }) => {
    try {
        const data = await agentSessionService.setModel(
            payload.sessionId,
            payload.model,
            payload.provider,
            typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined
        )
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:list-providers', async () => {
    try {
        const data = agentSessionService.listProviders()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:list-skills', async (_event, payload: { cwd?: string }) => {
    try {
        const data = await agentSessionService.listSkills(payload?.cwd)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-config', async () => {
    try {
        const data = {
            agentDir: agentSessionService.getAgentDir(),
            bundledSkillDir: getBundledSkillsRoot(),
            skillDirCandidates: agentSessionService.getSkillDirCandidates(),
            extraSkillDirs: agentSessionService.getExtraSkillDirs(),
            allowlist: agentSessionService.getAllowlist(),
            activeModel: agentSessionService.getActiveModel()
        }
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-skill-dirs', async (_event, payload: { dirs: string[] }) => {
    try {
        agentSessionService.setExtraSkillDirs(Array.isArray(payload?.dirs) ? payload.dirs : [])
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-skill-enabled', async (_event, payload: { name: string; enabled: boolean }) => {
    try {
        agentSessionService.setSkillDisabled(payload.name ?? '', !payload.enabled)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-global-rules', async () => {
    try {
        const data = await agentSessionService.readGlobalRules()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-global-rules', async (_event, payload: { content: string }) => {
    try {
        await agentSessionService.writeGlobalRules(typeof payload?.content === 'string' ? payload.content : '')
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-global-memory', async () => {
    try {
        const data = await agentSessionService.readGlobalMemory()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-global-memory', async (_event, payload: {
    preamble: string
    entries: AgentGlobalMemoryEntry[]
}) => {
    try {
        const data = await agentSessionService.writeGlobalMemory({
            preamble: typeof payload?.preamble === 'string' ? payload.preamble : '',
            entries: Array.isArray(payload?.entries) ? payload.entries : []
        })
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:allowlist-add', async (_event, payload: { tool: string; pattern: string }) => {
    try {
        const data = agentSessionService.addAllowlistEntry(payload.tool ?? '*', payload.pattern ?? '')
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// MCP 配置归 McpConfigService；变更只对新会话生效，运行中会话保持不变。
ipcMain.handle('mcp:list-servers', async () => {
    try {
        const data = {
            servers: agentSessionService.listMcpServers(),
            configErrors: agentSessionService.getMcpConfigService().getGlobalConfigErrors(),
            bridgeError: agentSessionService.getMcpBridgeError()
        }
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('mcp:upsert-server', async (_event, payload: Record<string, unknown>) => {
    try {
        if (!payload || typeof payload.name !== 'string') {
            return { success: false, error: 'name 参数缺失' }
        }
        const data = agentSessionService.getMcpConfigService().upsertServer(payload as never)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('mcp:remove-server', async (_event, payload: { name: string }) => {
    try {
        agentSessionService.getMcpConfigService().removeServer(payload?.name ?? '')
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('mcp:set-server-enabled', async (_event, payload: { name: string; enabled: boolean }) => {
    try {
        agentSessionService.getMcpConfigService().setServerEnabled(payload?.name ?? '', payload?.enabled !== false)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('mcp:set-server-trusted', async (_event, payload: { name: string; trusted: boolean }) => {
    try {
        agentSessionService.getMcpConfigService().setServerTrusted(payload?.name ?? '', payload?.trusted === true)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('mcp:get-server-log', async (_event, payload: { name?: string; maxLines?: number }) => {
    try {
        const data = await agentSessionService.getMcpConfigService().readLogTail(payload?.name, payload?.maxLines)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:allowlist-remove', async (_event, payload: { id: string }) => {
    try {
        agentSessionService.removeAllowlistEntry(payload.id)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-credential', async (_event, payload: { providerId: string; cred: { type: 'api_key'; key: string; env?: string } }) => {
    try {
        await agentSessionService.setCredential(payload.providerId, payload.cred)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:delete-credential', async (_event, payload: { providerId: string }) => {
    try {
        await agentSessionService.deleteCredential(payload.providerId)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-active-model', async () => {
    try {
        const data = agentSessionService.getActiveModel()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-runtime-snapshot', async (_event, payload?: { sessionId?: string; ownerId?: string }) => {
    try {
        const data = agentSessionService.getRuntimeSnapshot(payload?.sessionId, payload?.ownerId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-session-status', async (_event, payload?: { sessionId?: string; ownerId?: string }) => {
    try {
        const data = agentSessionService.getSessionStatus(payload?.sessionId, payload?.ownerId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-file-changes', async (_event, payload: { sessionId: string }) => {
    try {
        const data = await agentSessionService.getFileChanges(payload.sessionId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:revert-file-changes', async (_event, payload: { sessionId: string; paths?: string[] }) => {
    try {
        const err = await agentSessionService.revertFileChanges(payload.sessionId, payload.paths)
        if (err) return { success: false, error: err }
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:reapply-file-changes', async (_event, payload: { sessionId: string; paths?: string[] }) => {
    try {
        const err = await agentSessionService.reapplyFileChanges(payload.sessionId, payload.paths)
        if (err) return { success: false, error: err }
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:reveal-file', async (_event, payload: { path: string }) => {
    try {
        const { shell } = await import('electron')
        shell.showItemInFolder(payload.path)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// Agent 行内 chip 的磁盘存在性检查：面向工作区外/被文件树隐藏的绝对路径，
// 与 agent:reveal-file 同级信任边界（路径均来自本会话 agent 输出或用户输入）。
ipcMain.handle('agent:stat-file', async (_event, payload: { path: string }) => {
    try {
        const { stat } = await import('fs/promises')
        const fileStat = await stat(payload.path)
        if (!fileStat.isFile()) return { success: true, data: null }
        return { success: true, data: { mtime: fileStat.mtimeMs, size: fileStat.size } }
    } catch {
        return { success: true, data: null }
    }
})

ipcMain.handle('agent:check-files-stale', async (_event, payload: { sessionId: string; paths: string[]; kind: 'baseline' | 'target' }) => {
    try {
        const data = await agentSessionService.checkFilesStale(payload.sessionId, payload.paths, payload.kind)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// ---- 交互式终端（terminal:*）----
// 用户直接操作的 PTY 会话，不经 Agent 权限链——用户本人即权限主体。
// 会话绑定 event.sender，渲染进程销毁时由 TerminalService 自动回收。
ipcMain.handle('terminal:create', async (event, payload: { options?: TerminalCreateOptions }) => {
    try {
        const data = await terminalService.create(event.sender.id, payload?.options ?? {})
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('terminal:write', (event, payload: { sessionId: string; data: string }) => {
    try {
        if (!payload || typeof payload.sessionId !== 'string' || typeof payload.data !== 'string') {
            return { success: false, error: 'invalid payload' }
        }
        const data = terminalService.write(payload.sessionId, payload.data, event.sender.id)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('terminal:resize', (event, payload: { sessionId: string; cols: number; rows: number }) => {
    try {
        if (!payload || typeof payload.sessionId !== 'string') {
            return { success: false, error: 'invalid payload' }
        }
        terminalService.resize(payload.sessionId, payload.cols, payload.rows, event.sender.id)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('terminal:kill', (event, payload: { sessionId: string }) => {
    try {
        if (!payload || typeof payload.sessionId !== 'string') {
            return { success: false, error: 'invalid payload' }
        }
        terminalService.kill(payload.sessionId, event.sender.id)
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('terminal:list', (event) => {
    try {
        const data = terminalService.list(event.sender.id)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('terminal:detect-commands', async (_event, payload: { names?: unknown }) => {
    try {
        const names = Array.isArray(payload?.names) ? (payload.names as string[]).slice(0, 30) : []
        const data = await terminalService.detectCommands(names)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

// 进程树查询（终端关闭确认 + dock 活动点数据源）：
// 批量契约——全部会话合并单次系统全表查询（Windows 一次 CIM），渲染层合并轮询只付一次成本。
// 关闭决策永远以本接口实时查询为准（轮询快速位只做活动点展示，不参与决策）。
ipcMain.handle('terminal:getProcessTree', async (event, payload: { sessionIds?: unknown }) => {
    try {
        const sessionIds = Array.isArray(payload?.sessionIds)
            ? (payload.sessionIds as unknown[]).filter((id): id is string => typeof id === 'string').slice(0, 50)
            : []
        // 归属过滤：只允许查询本渲染进程名下的会话（跨窗口会话不可探测）
        const owned = new Set(terminalService.list(event.sender.id).map((info) => info.id))
        const data = await terminalService.getProcessTrees(sessionIds.filter((id) => owned.has(id)))
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-thinking-level', async (_event, payload: { sessionId: string; level: string; ownerId?: string }) => {
    try {
        const data = await agentSessionService.setThinkingLevel(
            payload.sessionId,
            payload.level as Parameters<typeof agentSessionService.setThinkingLevel>[1],
            typeof payload?.ownerId === 'string' && payload.ownerId.trim() ? payload.ownerId.trim() : undefined
        )
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:compact', async (_event, payload: { sessionId: string; instructions?: string }) => {
    try {
        const data = await agentSessionService.compactSession(payload.sessionId, payload.instructions)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-auto-compaction', async (_event, payload: { sessionId: string; enabled: boolean }) => {
    try {
        const data = agentSessionService.setAutoCompaction(payload.sessionId, payload.enabled)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-compaction-config', async () => {
    try {
        const data = agentSessionService.getCompressionConfig()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-compaction-config', async (_event, payload: { config: Record<string, unknown> }) => {
    try {
        const data = agentSessionService.setCompressionConfig(payload.config as Partial<import('../../shared/types/agentCompression').CompressionConfig>)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-session-naming-config', async () => {
    try {
        const data = agentSessionService.getSessionNamingConfig()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-session-naming-model', async (
    _event,
    payload: { modelOverride: string | null; thinkingLevel?: AgentThinkingLevel | null }
) => {
    try {
        agentSessionService.setSessionNamingModel(
            payload.modelOverride ?? null,
            payload.thinkingLevel
        )
        const data = agentSessionService.getSessionNamingConfig()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:test-session-naming-model', async () => {
    try {
        const data = await agentSessionService.testSessionNamingModel()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-model-approval-config', async () => {
    try {
        const data = agentSessionService.getModelApprovalConfig()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-model-approval-config', async (
    _event,
    payload: { modelOverride?: string | null; thinkingLevel?: AgentThinkingLevel | null }
) => {
    try {
        agentSessionService.setModelApprovalConfig({
            modelOverride: payload?.modelOverride,
            thinkingLevel: payload?.thinkingLevel
        })
        const data = agentSessionService.getModelApprovalConfig()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:test-model-approval', async () => {
    try {
        const data = await agentSessionService.testModelApproval()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-notify-config', async () => {
    try {
        const data = agentSessionService.getNotifyConfig()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-notify-enabled', async (_event, payload: { enabled: boolean }) => {
    try {
        const data = agentSessionService.setNotifyEnabled(payload.enabled !== false)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:list-unread-sessions', async () => {
    try {
        const data = agentSessionService.listUnreadSessionIds()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:clear-unread-session', async (_event, payload: { sessionId: string }) => {
    try {
        if (typeof payload?.sessionId === 'string' && payload.sessionId) {
            agentSessionService.clearUnread(payload.sessionId)
        }
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:login-provider', async (_event, payload: { providerId: string; type: 'api_key' | 'oauth' }) => {
    try {
        const data = agentSessionService.startProviderLogin(payload.providerId, payload.type)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:respond-provider-auth', async (_event, payload: { operationId: string; value: string }) => {
    try {
        const data = agentSessionService.respondProviderAuth(payload.operationId, payload.value)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:cancel-provider-auth', async (_event, payload: { operationId: string }) => {
    try {
        const data = agentSessionService.cancelProviderAuth(payload.operationId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:list-auth-operations', async () => {
    try {
        const data = agentSessionService.listAuthOperations()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:logout-provider', async (_event, payload: { providerId: string }) => {
    try {
        const data = await agentSessionService.logoutProvider(payload.providerId)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle(
    'agent:refresh-provider-models',
    async (_event, payload: { providerId: string; mode?: 'force' | 'stale' }) => {
        try {
            const data = await agentSessionService.refreshProviderModels(payload.providerId, {
                mode: payload.mode
            })
            return { success: true, data }
        } catch (err: unknown) {
            const error = err instanceof Error ? err.message : String(err)
            return { success: false, error }
        }
    }
)

ipcMain.handle('agent:set-provider-base-url', async (_event, payload: { providerId: string; baseUrl: string | null }) => {
    try {
        const data = await agentSessionService.setProviderBaseUrl(payload.providerId, payload.baseUrl)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:list-custom-gateways', async () => {
    try {
        const data = agentSessionService.listCustomGateways().map(({ apiKey: _k, ...rest }) => rest)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:add-custom-gateway', async (_event, payload: {
    providerId: string
    name: string
    baseUrl: string
    apiKey?: string
    api?: 'openai-completions' | 'openai-responses' | 'anthropic-messages'
    presetId?: string
    balanceUrl?: string
    balancePath?: string
}) => {
    try {
        await agentSessionService.addCustomGateway(payload)
        const data = agentSessionService.getRuntimeSnapshot()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:remove-custom-gateway', async (_event, payload: { providerId: string }) => {
    try {
        await agentSessionService.removeCustomGateway(payload.providerId)
        const data = agentSessionService.getRuntimeSnapshot()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:test-gateway-connection', async (_event, payload: {
    providerId?: string
    name?: string
    baseUrl: string
    apiKey?: string
    api?: 'openai-completions' | 'openai-responses' | 'anthropic-messages'
    balanceUrl?: string
    balancePath?: string
}) => {
    try {
        const data = await agentSessionService.testGatewayConnection(payload)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-provider-quotas', async (_event, payload?: { providerIds?: string[]; force?: boolean }) => {
    try {
        const data = await agentSessionService.getProviderQuotas(payload?.providerIds, payload?.force === true)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:refresh-provider-quota', async (_event, payload: { providerId: string }) => {
    try {
        const data = await agentSessionService.refreshProviderQuota(payload.providerId, true)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:get-model-connectivity', async () => {
    try {
        const data = agentSessionService.getModelConnectivityState()
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:test-model-connectivity', async (_event, payload?: { targets?: unknown }) => {
    try {
        const raw = Array.isArray(payload?.targets) ? payload.targets : []
        const targets: AgentModelConnectivityTarget[] = []
        for (const item of raw) {
            if (!item || typeof item !== 'object') continue
            const record = item as { providerId?: unknown; modelId?: unknown }
            const providerId = typeof record.providerId === 'string' ? record.providerId.trim() : ''
            const modelId = typeof record.modelId === 'string' ? record.modelId.trim() : ''
            if (!providerId || !modelId) continue
            targets.push({ providerId, modelId })
            if (targets.length >= 500) break
        }
        const data = agentSessionService.testModelConnectivity(targets)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:cancel-model-connectivity', async (_event, payload?: { runId?: unknown }) => {
    try {
        agentSessionService.cancelModelConnectivity(
            typeof payload?.runId === 'string' && payload.runId.trim() ? payload.runId.trim() : undefined
        )
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:clear-model-connectivity', async (_event, payload?: { providerId?: unknown }) => {
    try {
        agentSessionService.clearModelConnectivity(
            typeof payload?.providerId === 'string' && payload.providerId.trim() ? payload.providerId.trim() : undefined
        )
        return { success: true }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-provider-disabled', async (_event, payload: { providerId: string; disabled: boolean }) => {
    try {
        const data = agentSessionService.setProviderDisabled(payload.providerId, payload.disabled === true)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:set-model-favorite', async (_event, payload: { providerId: string; modelId: string; favored: boolean }) => {
    try {
        const data = agentSessionService.setModelFavorite(payload?.providerId, payload?.modelId, payload?.favored === true)
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})

ipcMain.handle('agent:remove-recent-models', async (_event, payload: { items: Array<{ providerId: string; modelId: string }> }) => {
    try {
        const data = agentSessionService.removeRecentModels(Array.isArray(payload?.items) ? payload.items : [])
        return { success: true, data }
    } catch (err: unknown) {
        const error = err instanceof Error ? err.message : String(err)
        return { success: false, error }
    }
})
}
