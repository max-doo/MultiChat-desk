// 文件面板的 React Context：为复用的 workbench 组件族注入所属 pane 的 store 实例。
//
// 无 Context 时回退 legacy pane（旧三栏工作台），保证旧页面零回归；
// 自由工作台文件面板用 <WorkbenchFilePaneProvider paneId={...}> 包裹后，
// 组件内部现有的 useWorkbenchStore((s) => ...) 选择器自动路由到对应 pane 实例。
//
// 注意：useWorkbenchStore.getState()/setState() 静态调用不感知 Context
// （事件回调里没有 React 上下文），组件内命令式用法须改用
// useWorkbenchPaneStoreApi() 拿到实例后再调用。

import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { useStore } from 'zustand'
import type { StoreApi, UseBoundStore } from 'zustand'
import type { WorkbenchStore } from './workbenchStore'

export type WorkbenchPaneStoreApi = UseBoundStore<StoreApi<WorkbenchStore>>

const WorkbenchPaneStoreContext = createContext<WorkbenchPaneStoreApi | null>(null)

// legacy 实例由 workbenchStore.ts 在创建后注入，打破模块循环依赖
let legacyStoreApi: WorkbenchPaneStoreApi | null = null

export function setLegacyWorkbenchStoreApi(api: WorkbenchPaneStoreApi): void {
  legacyStoreApi = api
}

export function getLegacyWorkbenchStoreApi(): WorkbenchPaneStoreApi {
  if (!legacyStoreApi) {
    throw new Error('[workbenchPaneContext] legacy workbench store 尚未初始化')
  }
  return legacyStoreApi
}

export interface WorkbenchFilePaneProviderProps {
  storeApi: WorkbenchPaneStoreApi
  /** 自由工作台文件面板的 paneId：伴读右键/注入链路据此路由目标工作区 */
  paneId?: string
  children: ReactNode
}

const WorkbenchFilePaneIdContext = createContext<string | null>(null)

export function WorkbenchFilePaneProvider({ storeApi, paneId, children }: WorkbenchFilePaneProviderProps): JSX.Element {
  const value = useMemo(() => storeApi, [storeApi])
  return (
    <WorkbenchPaneStoreContext.Provider value={value}>
      <WorkbenchFilePaneIdContext.Provider value={paneId ?? null}>
        {children}
      </WorkbenchFilePaneIdContext.Provider>
    </WorkbenchPaneStoreContext.Provider>
  )
}

/** 当前组件所处的自由工作台文件面板 paneId；legacy 三栏工作台或无 Context 时为 null */
export function useFilePaneId(): string | null {
  return useContext(WorkbenchFilePaneIdContext)
}

/**
 * 取当前 pane 的 store 实例；无 Context 时返回 legacy 实例。
 * 用于组件内命令式 getState()/setState()/action 调用（替代 useWorkbenchStore.getState()）。
 */
export function useWorkbenchPaneStoreApi(): WorkbenchPaneStoreApi {
  const ctx = useContext(WorkbenchPaneStoreContext)
  return ctx ?? getLegacyWorkbenchStoreApi()
}

/**
 * Context 感知的选择器 hook 内核：workbenchStore.ts 的 useWorkbenchStore 导出
 * 在保持原有签名的同时委托到这里，使全部既有 hook 用法自动按 pane 路由。
 */
export function usePaneStoreSelector<T>(selector: (state: WorkbenchStore) => T): T {
  const api = useWorkbenchPaneStoreApi()
  return useStore(api, selector)
}

/** 无 Context 时返回 null：用于判断当前是否处于自由工作台文件面板内 */
export function useFilePaneStoreApiOrNull(): WorkbenchPaneStoreApi | null {
  return useContext(WorkbenchPaneStoreContext)
}
