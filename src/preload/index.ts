import { contextBridge, ipcRenderer } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type { AppThemeState } from '../shared/types/appAppearance'
import { createWindowShellApi } from './domains/windowShell'
import { notesMindmapApi } from './domains/notesMindmap'
import { historyBackupApi } from './domains/historyBackup'
import { automationSessionApi } from './domains/automationSession'
import { browserApi } from './domains/browser'
import { workbenchApi } from './domains/workbench'
import { agentApi } from './domains/agent'
import { genofficeApi } from './domains/genoffice'

// 同步读取仅在 preload 顶层执行一次，避免每次调用重复 sendSync 阻塞渲染线程
const initialAppearanceState = ipcRenderer.sendSync('appearance:get-state-sync') as AppThemeState

const api = {
  ...createWindowShellApi(initialAppearanceState),
  ...notesMindmapApi,
  ...historyBackupApi,
  ...automationSessionApi,
  ...browserApi,
  ...workbenchApi,
  ...agentApi,
  ...genofficeApi
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore - 非隔离上下文直接挂载 window，类型定义在 env.d.ts
  window.electron = electronAPI
  // @ts-ignore - 非隔离上下文直接挂载 window，类型定义在 env.d.ts
  window.api = api
}

export type API = typeof api
export type * from '../shared/types/workbench'
export type * from '../shared/types/annotations'
