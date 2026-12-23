import { ipcRenderer } from 'electron'
import type { CliIntegrationStatus } from '../../shared/types/cli'
import type { CookieImportResult, ExternalAuthStatus, ExternalGoogleLoginRequest, GoogleCookieClearResult } from '../../shared/types/sessionCookies'
import type { TaskSplitTask } from '../../shared/types/taskSplit'
import type { UpdateResponse, UpdateState } from '../../shared/types/update'

export const automationSessionApi = {
  taskSplitStart: (goal: string, platform: string, windowCount: number): Promise<{ success: boolean; data?: TaskSplitTask; error?: string }> =>
    ipcRenderer.invoke('tasksplit:start', goal, platform, windowCount),
  taskSplitTask: (): Promise<{ success: boolean; data?: TaskSplitTask | null; error?: string }> =>
    ipcRenderer.invoke('tasksplit:task'),
  taskSplitCancel: (id: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('tasksplit:cancel', id),
  taskSplitShow: (id: string): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('tasksplit:show', id),
  onTaskSplitChanged: (cb: (task: TaskSplitTask) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, task: TaskSplitTask): void => cb(task)
    ipcRenderer.on('tasksplit:task-changed', handler)
    return () => ipcRenderer.removeListener('tasksplit:task-changed', handler)
  },
  updateGetState: (): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:get-state'),
  updateCheck: (): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:check'),
  updateStart: (candidateId: string): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:start', { candidateId }),
  updateDefer: (candidateId: string): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:defer', { candidateId }),
  updateInstall: (candidateId: string): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:install', { candidateId }),
  updateOpenDmg: (candidateId: string): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:open-dmg', { candidateId }),
  updateRevealDmg: (candidateId: string): Promise<UpdateResponse> =>
    ipcRenderer.invoke('update:reveal-dmg', { candidateId }),
  onUpdateStateChange: (callback: (state: UpdateState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, updateState: UpdateState): void => callback(updateState)
    ipcRenderer.on('update:state', listener)
    return () => {
      ipcRenderer.removeListener('update:state', listener)
    }
  },
  getAppVersion: (): Promise<{ success: boolean; data?: string; error?: string }> =>
    ipcRenderer.invoke('app:get-version'),
  onGeminiAccountSwitched: (callback: (url: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, url: string) => callback(url)
    ipcRenderer.on('gemini-account-switched', listener)
    return () => {
      ipcRenderer.removeListener('gemini-account-switched', listener)
    }
  },
  cliGetStatus: (): Promise<{ success: boolean; data?: CliIntegrationStatus; error?: string }> => ipcRenderer.invoke('cli:get-status'),
  cliAddToPath: (): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('cli:add-to-path'),
  cliDismissHint: (): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('cli:dismiss-hint'),
  cliOpenLocation: (target: 'cli' | 'skill'): Promise<{ success: boolean; error?: string }> => ipcRenderer.invoke('cli:open-location', target),
  cacheGetStats: (): Promise<{ success: boolean; data?: { bytes: number }; error?: string }> =>
    ipcRenderer.invoke('cache:get-stats'),
  cacheClear: (): Promise<{ success: boolean; data?: { remainingBytes: number; freedBytes: number }; error?: string }> =>
    ipcRenderer.invoke('cache:clear'),
  sessionOpenGoogleAuthWindow: (): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('session:open-google-auth-window'),
  sessionClearGoogleCookies: (): Promise<{ success: boolean; data?: GoogleCookieClearResult; error?: string }> =>
    ipcRenderer.invoke('session:clear-google-cookies'),
  sessionImportCookiesJson: (rawJson: string): Promise<{ success: boolean; data?: CookieImportResult; error?: string }> =>
    ipcRenderer.invoke('session:import-cookies-json', rawJson),
  sessionStartExternalGoogleLogin: (req?: ExternalGoogleLoginRequest): Promise<{ success: boolean; data?: ExternalAuthStatus; error?: string }> =>
    ipcRenderer.invoke('session:start-external-google-login', req),
  sessionFinishExternalGoogleLogin: (): Promise<{ success: boolean; data?: ExternalAuthStatus; error?: string }> =>
    ipcRenderer.invoke('session:finish-external-google-login'),
  sessionCancelExternalGoogleLogin: (): Promise<{ success: boolean; data?: ExternalAuthStatus; error?: string }> =>
    ipcRenderer.invoke('session:cancel-external-google-login'),
  sessionGetExternalAuthStatus: (): Promise<{ success: boolean; data?: ExternalAuthStatus; error?: string }> =>
    ipcRenderer.invoke('session:get-external-auth-status'),
  onExternalAuthStatus: (cb: (status: ExternalAuthStatus) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, status: ExternalAuthStatus): void => cb(status)
    ipcRenderer.on('session:external-auth-status', handler)
    return () => { ipcRenderer.removeListener('session:external-auth-status', handler) }
  },
  automationExecute: (platformId: string, prompt: string): Promise<{ success: boolean; data?: unknown; error?: string }> => ipcRenderer.invoke('automation:execute', platformId, prompt),
  automationCollectResult: (platformId: string): Promise<{ success: boolean; data?: string; error?: string }> => ipcRenderer.invoke('automation:collect-result', platformId),
  automationDevTestExec: (platformId: string, prompt: string): Promise<{ success: boolean; data?: unknown; error?: string }> => ipcRenderer.invoke('automation:dev-test-exec', platformId, prompt),
  /** 发送 prompt 并延迟收集结果（collectDelayMs 默认 5000ms） */
  automationSendPrompt: (platformId: string, prompt: string, collectDelayMs?: number): Promise<{ success: boolean; data?: string; error?: string }> => ipcRenderer.invoke('automation:send-prompt', platformId, prompt, collectDelayMs),
  /** 仅收集指定平台的最新回复 */
  automationCollect: (platformId: string): Promise<{ success: boolean; data?: string; error?: string }> => ipcRenderer.invoke('automation:collect', platformId),
  /** 查询各平台当前登录态（不触发额外网页加载） */
  getPlatformAuthStates: (platformIds?: string[]): Promise<{
    success: boolean
    data?: Record<string, { platform: string; signedIn?: boolean; matchedCookie?: string; source?: 'cookie' | 'storage' | 'cache' }>
    error?: string
  }> => ipcRenderer.invoke('auth:platform-states', platformIds)
}
