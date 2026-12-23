import { ipcRenderer } from 'electron'
import type { AgentApprovalRequestWire, AgentApprovalSettledWire } from './shared'
import type { CompressionConfig } from '../../shared/types/agentCompression'
import type { AgentActiveModel, AgentAuthOperation, AgentAuthType, AgentCompactResult, AgentCustomGatewaySpec, AgentEditorContext, AgentFavoriteModel, AgentForkOrigin, AgentGatewayTestResult, AgentGlobalMemoryEntry, AgentGlobalMemoryFile, AgentModelConnectivityEvent, AgentModelConnectivityRunInfo, AgentModelConnectivityState, AgentModelConnectivityTarget, AgentProviderQuota, AgentRuntimeSnapshot, AgentSessionStatus, AgentThinkingLevel, AgentWorkspaceLeaseEvent } from '../../shared/types/agentRuntime'
import type { SessionNamingBatchResult, SessionNamingConfigView } from '../../shared/types/sessionNaming'
import type { WorkerChangedPayload, WorkerRecord } from '../../shared/types/subagent'
import type { TerminalCreateOptions, TerminalDataEvent, TerminalExitEvent, TerminalProcessNode, TerminalSessionInfo } from '../../shared/types/terminal'

export const agentApi = {
  agentPrompt: (sessionId: string, prompt: string, attachments?: string[], streamingBehavior?: 'steer' | 'followUp', images?: Array<{ data: string; mimeType: string }>, editorContext?: AgentEditorContext): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('agent:prompt', { sessionId, prompt, attachments, streamingBehavior, images, editorContext }),
  agentAbort: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:abort', { sessionId }),
  agentContinue: (sessionId: string, editorContext?: AgentEditorContext): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:continue', { sessionId, editorContext }),
  agentCancelQueued: (sessionId: string, kind: 'steer' | 'followUp', index: number): Promise<{ success: boolean; data?: { cancelled: boolean; text?: string; images?: Array<{ data: string; mimeType: string }> }; error?: string }> =>
    ipcRenderer.invoke('agent:cancel-queued', { sessionId, kind, index }),
  agentNewSession: (cwd?: string, options?: { ownerId?: string; pinned?: boolean }): Promise<{ success: boolean; data?: { sessionId: string; permissionMode?: string }; error?: string }> =>
    ipcRenderer.invoke('agent:new-session', { cwd, ownerId: options?.ownerId, pinned: options?.pinned }),
  agentListSessions: (): Promise<{
    success: boolean
    data?: Array<{
      id: string
      title: string
      name?: string
      createdAt: number
      updatedAt: number
      cwd?: string
      model?: string
      pinned?: boolean
      isRunning?: boolean
      pendingApprovalCount?: number
      parentSessionId?: string
      parentSessionTitle?: string
      firstBranchMessage?: string
    }>
    error?: string
  }> => ipcRenderer.invoke('agent:list-sessions'),
  agentResumeSession: (sessionId: string, options?: { ownerId?: string; pinned?: boolean }): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('agent:resume-session', { sessionId, ownerId: options?.ownerId, pinned: options?.pinned }),
  /** pinned 会话不被空闲淘汰；面板挂载时置 true、卸载时置 false */
  agentPinSession: (sessionId: string, pinned?: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:pin-session', { sessionId, pinned }),
  agentDeleteSession: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:delete-session', { sessionId }),
  agentRenameSession: (sessionId: string, name: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:rename-session', { sessionId, name }),
  agentNameUntitledSessions: (excludeSessionId?: string): Promise<{
    success: boolean
    data?: SessionNamingBatchResult
    error?: string
  }> => ipcRenderer.invoke('agent:name-untitled-sessions', { excludeSessionId }),
  agentGenerateSessionTitle: (sessionId: string): Promise<{
    success: boolean
    data?: { title: string }
    error?: string
  }> => ipcRenderer.invoke('agent:generate-session-title', { sessionId }),
  agentSetSessionPinned: (sessionId: string, pinned: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-session-pinned', { sessionId, pinned }),
  agentRewind: (sessionId: string, entryId?: string, revertFiles?: boolean): Promise<{ success: boolean; data?: { editorText: string; images?: Array<{ data: string; mimeType: string }> }; error?: string }> =>
    ipcRenderer.invoke('agent:rewind', { sessionId, entryId, revertFiles }),
  agentForkSession: (sessionId: string, leafId?: string): Promise<{ success: boolean; data?: { sessionId: string; forkOrigin?: AgentForkOrigin }; error?: string }> =>
    ipcRenderer.invoke('agent:fork-session', { sessionId, leafId }),
  agentListBranchUserEntries: (sessionId: string): Promise<{ success: boolean; data?: Array<{ entryId: string; text: string }>; error?: string }> =>
    ipcRenderer.invoke('agent:list-branch-user-entries', { sessionId }),
  agentGetSessionExport: (sessionId: string): Promise<{ success: boolean; data?: { filePath: string | null; transcript: string }; error?: string }> =>
    ipcRenderer.invoke('agent:get-session-export', { sessionId }),
  agentResolveApproval: (requestId: string, decision: 'allow' | 'always' | 'deny', pattern?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:resolve-approval', { requestId, decision, pattern }),
  agentGetPendingApprovals: (sessionId?: string): Promise<{ success: boolean; data?: AgentApprovalRequestWire[]; error?: string }> =>
    ipcRenderer.invoke('agent:get-pending-approvals', sessionId ? { sessionId } : {}),
  agentSetPermissionMode: (sessionId: string, mode: 'default' | 'auto' | 'bypass' | 'full' | 'restricted' | 'readonly', ownerId?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-permission-mode', { sessionId, mode, ownerId }),
  agentGetPermissionMode: (sessionId?: string, ownerId?: string): Promise<{ success: boolean; data?: 'auto' | 'bypass' | 'readonly'; error?: string }> =>
    ipcRenderer.invoke('agent:get-permission-mode', sessionId || ownerId ? { sessionId, ownerId } : {}),
  agentSetModel: (sessionId: string, model: string, provider?: string, ownerId?: string): Promise<{ success: boolean; data?: { appliedTiming: 'immediate' | 'next_message' }; error?: string }> =>
    ipcRenderer.invoke('agent:set-model', { sessionId, model, provider, ownerId }),
  agentListProviders: (): Promise<{ success: boolean; data?: Array<{ providerId: string; displayName: string; configured: boolean; authStatus?: { ok: boolean; error?: string }; models: string[] }>; error?: string }> =>
    ipcRenderer.invoke('agent:list-providers'),
  agentSetCredential: (providerId: string, cred: { type: 'api_key'; key: string; env?: string }): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-credential', { providerId, cred }),
  agentDeleteCredential: (providerId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:delete-credential', { providerId }),
  agentGetActiveModel: (): Promise<{ success: boolean; data?: { providerId: string; modelId: string; baseUrl?: string }; error?: string }> =>
    ipcRenderer.invoke('agent:get-active-model'),
  agentListSkills: (cwd?: string): Promise<{ success: boolean; data?: Array<{ name: string; description: string; filePath: string; baseDir: string; disableModelInvocation: boolean; source: 'bundled' | 'default' | 'extra' | 'project' | 'other'; enabled: boolean }>; error?: string }> =>
    ipcRenderer.invoke('agent:list-skills', { cwd }),
  agentSetSkillEnabled: (name: string, enabled: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-skill-enabled', { name, enabled }),
  agentGetGlobalRules: (): Promise<{ success: boolean; data?: { path: string; content: string }; error?: string }> =>
    ipcRenderer.invoke('agent:get-global-rules'),
  agentSetGlobalRules: (content: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-global-rules', { content }),
  agentGetGlobalMemory: (): Promise<{ success: boolean; data?: AgentGlobalMemoryFile; error?: string }> =>
    ipcRenderer.invoke('agent:get-global-memory'),
  agentSetGlobalMemory: (input: {
    preamble: string
    entries: AgentGlobalMemoryEntry[]
  }): Promise<{ success: boolean; data?: { lines: number }; error?: string }> =>
    ipcRenderer.invoke('agent:set-global-memory', input),
  agentGetConfig: (): Promise<{
    success: boolean
    data?: {
      agentDir: string
      bundledSkillDir: string | null
      skillDirCandidates: Array<{ path: string; exists: boolean; isDefault: boolean }>
      extraSkillDirs: string[]
      allowlist: Array<{ id: string; tool: string; pattern: string; createdAt: number }>
      activeModel: { providerId: string; modelId: string; baseUrl?: string }
    }
    error?: string
  }> => ipcRenderer.invoke('agent:get-config'),
  agentSetSkillDirs: (dirs: string[]): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:set-skill-dirs', { dirs }),
  agentAllowlistAdd: (tool: string, pattern: string): Promise<{ success: boolean; data?: { id: string; tool: string; pattern: string; createdAt: number }; error?: string }> =>
    ipcRenderer.invoke('agent:allowlist-add', { tool, pattern }),
  agentAllowlistRemove: (id: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:allowlist-remove', { id }),
  // MCP 服务器配置（docs/agent/agent-mcp-integration-design.md）
  mcpListServers: (): Promise<{ success: boolean; data?: { servers: Array<Record<string, unknown>>; configErrors: string[]; bridgeError: string | null }; error?: string }> =>
    ipcRenderer.invoke('mcp:list-servers'),
  mcpUpsertServer: (input: Record<string, unknown>): Promise<{ success: boolean; data?: { replaced: boolean }; error?: string }> =>
    ipcRenderer.invoke('mcp:upsert-server', input),
  mcpRemoveServer: (name: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('mcp:remove-server', { name }),
  mcpSetServerEnabled: (name: string, enabled: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('mcp:set-server-enabled', { name, enabled }),
  mcpSetServerTrusted: (name: string, trusted: boolean): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('mcp:set-server-trusted', { name, trusted }),
  mcpGetServerLog: (name?: string, maxLines?: number): Promise<{ success: boolean; data?: string[]; error?: string }> =>
    ipcRenderer.invoke('mcp:get-server-log', { name, maxLines }),
  agentGetRuntimeSnapshot: (sessionId?: string, ownerId?: string): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:get-runtime-snapshot', { sessionId, ownerId }),
  agentGetSessionStatus: (sessionId?: string, ownerId?: string): Promise<{ success: boolean; data?: AgentSessionStatus | null; error?: string }> =>
    ipcRenderer.invoke('agent:get-session-status', { sessionId, ownerId }),
  agentSetThinkingLevel: (sessionId: string, level: AgentThinkingLevel, ownerId?: string): Promise<{ success: boolean; data?: AgentActiveModel; error?: string }> =>
    ipcRenderer.invoke('agent:set-thinking-level', { sessionId, level, ownerId }),
  agentCompact: (sessionId: string, instructions?: string): Promise<{ success: boolean; data?: AgentCompactResult; error?: string }> =>
    ipcRenderer.invoke('agent:compact', { sessionId, instructions }),
  agentSetAutoCompaction: (sessionId: string, enabled: boolean): Promise<{ success: boolean; data?: AgentSessionStatus | null; error?: string }> =>
    ipcRenderer.invoke('agent:set-auto-compaction', { sessionId, enabled }),
  agentGetCompactionConfig: (): Promise<{ success: boolean; data?: CompressionConfig; error?: string }> =>
    ipcRenderer.invoke('agent:get-compaction-config'),
  agentSetCompactionConfig: (config: Partial<CompressionConfig>): Promise<{ success: boolean; data?: CompressionConfig; error?: string }> =>
    ipcRenderer.invoke('agent:set-compaction-config', { config }),
  agentGetSessionNamingConfig: (): Promise<{ success: boolean; data?: SessionNamingConfigView; error?: string }> =>
    ipcRenderer.invoke('agent:get-session-naming-config'),
  agentSetSessionNamingModel: (
    modelOverride: string | null,
    thinkingLevel?: AgentThinkingLevel | null
  ): Promise<{ success: boolean; data?: import('../../shared/types/sessionNaming').SessionNamingConfigView; error?: string }> =>
    ipcRenderer.invoke('agent:set-session-naming-model', { modelOverride, thinkingLevel }),
  agentTestSessionNamingModel: (): Promise<{ success: boolean; data?: import('../../shared/types/sessionNaming').SessionNamingTestResult; error?: string }> =>
    ipcRenderer.invoke('agent:test-session-naming-model'),
  agentGetModelApprovalConfig: (): Promise<{ success: boolean; data?: import('../../shared/types/modelApproval').ModelApprovalConfigView; error?: string }> =>
    ipcRenderer.invoke('agent:get-model-approval-config'),
  agentSetModelApprovalConfig: (patch: {
    modelOverride?: string | null
    thinkingLevel?: AgentThinkingLevel | null
  }): Promise<{ success: boolean; data?: import('../../shared/types/modelApproval').ModelApprovalConfigView; error?: string }> =>
    ipcRenderer.invoke('agent:set-model-approval-config', patch),
  agentTestModelApproval: (): Promise<{ success: boolean; data?: import('../../shared/types/modelApproval').ModelApprovalTestResult; error?: string }> =>
    ipcRenderer.invoke('agent:test-model-approval'),
  agentGetNotifyConfig: (): Promise<{ success: boolean; data?: { enabled: boolean }; error?: string }> =>
    ipcRenderer.invoke('agent:get-notify-config'),
  agentSetNotifyEnabled: (enabled: boolean): Promise<{ success: boolean; data?: { enabled: boolean }; error?: string }> =>
    ipcRenderer.invoke('agent:set-notify-enabled', { enabled }),
  agentListUnreadSessions: (): Promise<{ success: boolean; data?: string[]; error?: string }> =>
    ipcRenderer.invoke('agent:list-unread-sessions'),
  agentClearUnreadSession: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:clear-unread-session', { sessionId }),
  onAgentUnreadChanged: (cb: (payload: { ids: string[] }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { ids: string[] }): void => cb(payload)
    ipcRenderer.on('agent:unread-changed', handler)
    return () => { ipcRenderer.removeListener('agent:unread-changed', handler) }
  },
  onAgentOpenSession: (cb: (payload: { sessionId: string }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { sessionId: string }): void => cb(payload)
    ipcRenderer.on('agent:open-session', handler)
    return () => { ipcRenderer.removeListener('agent:open-session', handler) }
  },
  agentLoginProvider: (providerId: string, type: AgentAuthType): Promise<{ success: boolean; data?: AgentAuthOperation; error?: string }> =>
    ipcRenderer.invoke('agent:login-provider', { providerId, type }),
  agentRespondProviderAuth: (operationId: string, value: string): Promise<{ success: boolean; data?: AgentAuthOperation; error?: string }> =>
    ipcRenderer.invoke('agent:respond-provider-auth', { operationId, value }),
  agentCancelProviderAuth: (operationId: string): Promise<{ success: boolean; data?: AgentAuthOperation; error?: string }> =>
    ipcRenderer.invoke('agent:cancel-provider-auth', { operationId }),
  agentListAuthOperations: (): Promise<{ success: boolean; data?: AgentAuthOperation[]; error?: string }> =>
    ipcRenderer.invoke('agent:list-auth-operations'),
  agentLogoutProvider: (providerId: string): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:logout-provider', { providerId }),
  agentRefreshProviderModels: (
    providerId: string,
    options?: { mode?: 'force' | 'stale' }
  ): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:refresh-provider-models', { providerId, mode: options?.mode }),
  agentSetProviderBaseUrl: (providerId: string, baseUrl: string | null): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:set-provider-base-url', { providerId, baseUrl }),
  agentListCustomGateways: (): Promise<{ success: boolean; data?: Array<Omit<AgentCustomGatewaySpec, 'apiKey'>>; error?: string }> =>
    ipcRenderer.invoke('agent:list-custom-gateways'),
  agentAddCustomGateway: (spec: AgentCustomGatewaySpec): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:add-custom-gateway', spec),
  agentRemoveCustomGateway: (providerId: string): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:remove-custom-gateway', { providerId }),
  agentTestGatewayConnection: (spec: Omit<AgentCustomGatewaySpec, 'providerId' | 'name'> & { providerId?: string; name?: string }): Promise<{ success: boolean; data?: AgentGatewayTestResult; error?: string }> =>
    ipcRenderer.invoke('agent:test-gateway-connection', spec),
  agentGetProviderQuotas: (options?: { providerIds?: string[]; force?: boolean }): Promise<{ success: boolean; data?: Record<string, AgentProviderQuota>; error?: string }> =>
    ipcRenderer.invoke('agent:get-provider-quotas', options),
  agentRefreshProviderQuota: (providerId: string): Promise<{ success: boolean; data?: AgentProviderQuota | null; error?: string }> =>
    ipcRenderer.invoke('agent:refresh-provider-quota', { providerId }),
  onAgentProviderQuotaUpdated: (cb: (payload: { quota: AgentProviderQuota }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { quota: AgentProviderQuota }): void => cb(payload)
    ipcRenderer.on('agent:provider-quota-updated', handler)
    return () => { ipcRenderer.removeListener('agent:provider-quota-updated', handler) }
  },
  agentGetModelConnectivity: (): Promise<{ success: boolean; data?: AgentModelConnectivityState; error?: string }> =>
    ipcRenderer.invoke('agent:get-model-connectivity'),
  agentTestModelConnectivity: (targets: AgentModelConnectivityTarget[]): Promise<{ success: boolean; data?: AgentModelConnectivityRunInfo; error?: string }> =>
    ipcRenderer.invoke('agent:test-model-connectivity', { targets }),
  agentCancelModelConnectivity: (runId?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:cancel-model-connectivity', { runId }),
  agentClearModelConnectivity: (providerId?: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:clear-model-connectivity', { providerId }),
  onAgentModelConnectivityUpdated: (cb: (payload: AgentModelConnectivityEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentModelConnectivityEvent): void => cb(payload)
    ipcRenderer.on('agent:model-connectivity-updated', handler)
    return () => { ipcRenderer.removeListener('agent:model-connectivity-updated', handler) }
  },
  agentSetProviderDisabled: (providerId: string, disabled: boolean): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:set-provider-disabled', { providerId, disabled }),
  agentSetModelFavorite: (providerId: string, modelId: string, favored: boolean): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:set-model-favorite', { providerId, modelId, favored }),
  agentRemoveRecentModels: (items: AgentFavoriteModel[]): Promise<{ success: boolean; data?: AgentRuntimeSnapshot; error?: string }> =>
    ipcRenderer.invoke('agent:remove-recent-models', { items }),
  onAgentProviderAuthChanged: (cb: (payload: { operation: AgentAuthOperation }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { operation: AgentAuthOperation }): void => cb(payload)
    ipcRenderer.on('agent:provider-auth-changed', handler)
    return () => { ipcRenderer.removeListener('agent:provider-auth-changed', handler) }
  },
  onAgentRuntimeChanged: (cb: (payload: { reason: string }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { reason: string }): void => cb(payload)
    ipcRenderer.on('agent:runtime-changed', handler)
    return () => { ipcRenderer.removeListener('agent:runtime-changed', handler) }
  },
  onAgentSessionStatus: (cb: (payload: { sessionId: string; status: AgentSessionStatus }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { sessionId: string; status: AgentSessionStatus }): void => cb(payload)
    ipcRenderer.on('agent:session-status', handler)
    return () => { ipcRenderer.removeListener('agent:session-status', handler) }
  },
  onAgentEvent: (cb: (payload: { sessionId: string; event: unknown }) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { sessionId: string; event: unknown }): void => cb(payload)
    ipcRenderer.on('agent:event', handler)
    return () => { ipcRenderer.removeListener('agent:event', handler) }
  },
  // ---- Worker（子 Agent）通道族：未接线时 invoke 返回 error 'worker service not wired' ----
  agentWorkerList: (sessionId: string): Promise<{ success: boolean; data?: WorkerRecord[]; error?: string }> =>
    ipcRenderer.invoke('agent:worker-list', { sessionId }),
  agentWorkerTranscript: (workerId: string): Promise<{ success: boolean; data?: unknown[]; error?: string }> =>
    ipcRenderer.invoke('agent:worker-transcript', { workerId }),
  agentWorkerSteer: (workerId: string, message: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:worker-steer', { workerId, message, source: 'user' }),
  agentWorkerAbort: (workerId: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:worker-abort', { workerId }),
  agentWorkerResume: (workerId: string, prompt: string): Promise<{ success: boolean; data?: unknown; error?: string }> =>
    ipcRenderer.invoke('agent:worker-resume', { workerId, prompt }),
  onAgentWorkerChanged: (cb: (payload: WorkerChangedPayload) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: WorkerChangedPayload): void => cb(payload)
    ipcRenderer.on('agent:worker-changed', handler)
    return () => { ipcRenderer.removeListener('agent:worker-changed', handler) }
  },
  onAgentApprovalRequest: (cb: (payload: AgentApprovalRequestWire) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentApprovalRequestWire): void => cb(payload)
    ipcRenderer.on('agent:approval-request', handler)
    return () => { ipcRenderer.removeListener('agent:approval-request', handler) }
  },
  onAgentApprovalSettled: (cb: (payload: AgentApprovalSettledWire) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentApprovalSettledWire): void => cb(payload)
    ipcRenderer.on('agent:approval-settled', handler)
    return () => { ipcRenderer.removeListener('agent:approval-settled', handler) }
  },
  agentGetFileChanges: (sessionId: string): Promise<{ success: boolean; data?: import('../../shared/types/agentRuntime').AgentTurnFileChanges | null; error?: string }> =>
    ipcRenderer.invoke('agent:get-file-changes', { sessionId }),
  agentRevertFileChanges: (sessionId: string, paths?: string[]): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:revert-file-changes', { sessionId, paths }),
  agentReapplyFileChanges: (sessionId: string, paths?: string[]): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:reapply-file-changes', { sessionId, paths }),
  agentRevealFile: (absolutePath: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('agent:reveal-file', { path: absolutePath }),
  agentStatFile: (absolutePath: string): Promise<{ success: boolean; data?: { mtime: number; size: number } | null; error?: string }> =>
    ipcRenderer.invoke('agent:stat-file', { path: absolutePath }),
  agentCheckFilesStale: (sessionId: string, paths: string[], kind: 'baseline' | 'target'): Promise<{ success: boolean; data?: Record<string, boolean>; error?: string }> =>
    ipcRenderer.invoke('agent:check-files-stale', { sessionId, paths, kind }),
  /** 文件或 Git 仓库写锁的会话级等待状态 */
  onAgentWorkspaceLease: (cb: (payload: AgentWorkspaceLeaseEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AgentWorkspaceLeaseEvent): void => cb(payload)
    ipcRenderer.on('agent:workspace-lease', handler)
    return () => { ipcRenderer.removeListener('agent:workspace-lease', handler) }
  },
  // ---- 交互式终端（terminal:*；用户直接操作的 PTY，不经 Agent 权限链）----
  terminal: {
    create: (options?: TerminalCreateOptions): Promise<{ success: boolean; data?: TerminalSessionInfo; error?: string }> =>
      ipcRenderer.invoke('terminal:create', { options }),
    /** 返回实际写入长度与截断标记——大粘贴超 256K chars 会被截断，调用方需感知 */
    write: (sessionId: string, data: string): Promise<{ success: boolean; data?: { written: number; truncated: boolean }; error?: string }> =>
      ipcRenderer.invoke('terminal:write', { sessionId, data }),
    resize: (sessionId: string, cols: number, rows: number): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('terminal:resize', { sessionId, cols, rows }),
    kill: (sessionId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('terminal:kill', { sessionId }),
    /** 列出当前渲染进程名下仍存活的会话（页面刷新后可重连） */
    list: (): Promise<{ success: boolean; data?: TerminalSessionInfo[]; error?: string }> =>
      ipcRenderer.invoke('terminal:list'),
    /** 按主进程 PATH 探测命令可用性（与 PTY 子进程同环境）；输入限字母数字与 . _ - */
    detectCommands: (names: string[]): Promise<{ success: boolean; data?: Record<string, boolean>; error?: string }> =>
      ipcRenderer.invoke('terminal:detect-commands', { names }),
    /** 进程树批量查询（终端关闭确认/活动点）：返回 sessionId → 子孙进程清单（上限 20 条/会话） */
    getProcessTree: (sessionIds: string[]): Promise<{ success: boolean; data?: Record<string, TerminalProcessNode[]>; error?: string }> =>
      ipcRenderer.invoke('terminal:getProcessTree', { sessionIds }),
    onData: (cb: (payload: TerminalDataEvent) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: TerminalDataEvent): void => cb(payload)
      ipcRenderer.on('terminal:data', handler)
      return () => { ipcRenderer.removeListener('terminal:data', handler) }
    },
    onExit: (cb: (payload: TerminalExitEvent) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: TerminalExitEvent): void => cb(payload)
      ipcRenderer.on('terminal:exit', handler)
      return () => { ipcRenderer.removeListener('terminal:exit', handler) }
    }
  }
}
