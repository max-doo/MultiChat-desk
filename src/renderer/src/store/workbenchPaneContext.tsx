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

// —————————————————————————————— 保活视图的门控 store（文件切换性能优化 2.1） ——————————————————————————————
//
// 语义：
// - 活动（本文件是当前标签）时，门控 store 透明透传真实 pane store 的状态与通知；
// - 隐藏时，getState 冻结在该文件最后一次处于活动状态时的快照上，且不再转发通知——
//   隐藏视图不重新渲染，也读不到其他文件的数据；
// - 冻结点捕获：对真实 store 的唯一订阅里，zustand 监听回调提供 (state, prevState)。
//   openFile 用一次 set 原子写入新文件的全部字段，因此当 prevState 属于本文件、
//   state 不再属于本文件时，prevState 就是本文件活动态的最后一份完整快照。

export interface SurfaceStoreApi extends WorkbenchPaneStoreApi {
  /** 真实 pane store；凡是把 store api 当作 pane 身份使用的地方，都要用这个对象 */
  readonly realApi: WorkbenchPaneStoreApi
  /** 本视图所属文件的相对路径 */
  readonly filePath: string
}

/** 内部控制面：订阅生命周期由视图根组件管理，不暴露给业务组件 */
interface SurfaceStoreControl {
  connect(): void
  disconnect(): void
}

/**
 * 状态是否属于 filePath 对应文件的活跃视图。
 * 判定与 WorkbenchEditor 决定显示哪个文件的条件一致：activeFilePath 指向本文件，
 * 且活动标签就是本文件——网页标签激活时 activeFilePath 可能仍保留上一个文件，
 * 此时文件视图视为隐藏，必须同时检查 activeTabPath。
 */
function stateBelongsToSurface(state: WorkbenchStore, filePath: string): boolean {
  return state.activeFilePath === filePath && state.activeTabPath === filePath
}

export function createSurfaceStoreApi(realApi: WorkbenchPaneStoreApi, filePath: string): SurfaceStoreApi {
  let frozen: WorkbenchStore | null = null
  let connected = false
  const listeners = new Set<() => void>()
  const notify = (state?: WorkbenchStore, prevState?: WorkbenchStore): void => {
    // zustand 契约：监听回调收到 (state, prevState) 双参——
    // 手工订阅者（如 MarkdownEditor 的 fileTree 刷新）依赖该签名，
    // 无参调用会让 state 读成 undefined（2026-12-06 保活冒烟实证崩溃根因）
    listeners.forEach((listener) => (listener as (s?: WorkbenchStore, p?: WorkbenchStore) => void)(state, prevState))
  }

  const realListener = (state: WorkbenchStore, prevState: WorkbenchStore): void => {
    if (stateBelongsToSurface(state, filePath)) {
      // 活动期全量透传；隐藏 → 活动的解冻点也走同一通知（合并为一次）
      frozen = null
      notify(state, prevState)
      return
    }
    if (stateBelongsToSurface(prevState, filePath)) {
      // 归属切换点：prevState 是本文件活动态的最后一份完整快照。
      // 不再额外通知：隐藏前最后一次透传已把组件渲染到这份快照等价的状态上。
      frozen = prevState
      return
    }
    // 隐藏中：吞掉全部通知
  }

  const control: SurfaceStoreControl = {
    connect(): void {
      if (connected) return
      connected = true
      unsubscribeReal = realApi.subscribe(realListener)
    },
    disconnect(): void {
      if (!connected) return
      connected = false
      unsubscribeReal?.()
      unsubscribeReal = null
    }
  }
  let unsubscribeReal: (() => void) | null = null

  const getState = (): WorkbenchStore => {
    const snapshot = frozen ?? realApi.getState()
    if (import.meta.env.DEV && frozen) {
      if (frozen.activeFilePath !== filePath) {
        console.warn(`[surfaceStore] 冻结快照归属异常：${filePath} vs ${frozen.activeFilePath ?? 'null'}`)
      }
    }
    return snapshot
  }

  // 形态复刻 zustand UseBoundStore：直接调用等价于 useStore(api)。
  // 业务组件不直接调用门控 store（统一走 useWorkbenchStore 选择器），
  // 该签名仅为满足 WorkbenchPaneStoreApi 类型契约。
  const useSurfaceStore = (<T,>(selector?: (state: WorkbenchStore) => T) =>
    useStore(api, selector as never)) as SurfaceStoreApi & SurfaceStoreControl

  const api = useSurfaceStore
  Object.assign(api, { realApi, filePath })
  api.getState = getState
  api.getInitialState = () => realApi.getInitialState()
  api.setState = ((partial: never, replace?: never) => {
    if (import.meta.env.DEV && frozen) {
      console.warn(`[surfaceStore] 隐藏视图向真实 store 写入（${filePath}）——隐藏视图不应产生写入`)
    }
    realApi.setState(partial as never, replace as never)
  }) as never
  // zustand 签名是 (state, prevState) 双参，但 React/useSyncExternalStore 只传无参 listener——
  // 门控转发语义只对「有变化」这一事实感兴趣，内部统一按无参持有与调用。
  api.subscribe = ((listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }) as typeof api.subscribe
  api.destroy = (): void => {
    control.disconnect()
    listeners.clear()
  }
  api.connect = control.connect
  api.disconnect = control.disconnect
  return api
}

/** 连接/断开门控 store 对真实 store 的订阅；仅供视图根组件调用 */
export function connectSurfaceStore(api: SurfaceStoreApi): () => void {
  const control = api as SurfaceStoreApi & SurfaceStoreControl
  control.connect()
  return () => (api as SurfaceStoreApi & SurfaceStoreControl).disconnect()
}

/** 把 store api 还原为真实 pane store（不是门控 store 时原样返回） */
export function resolveRealPaneApi(api: WorkbenchPaneStoreApi): WorkbenchPaneStoreApi {
  const maybeSurface = api as Partial<SurfaceStoreApi>
  return maybeSurface.realApi ?? api
}

const SurfaceActiveContext = createContext<boolean>(true)

/** 当前组件所在的文件视图是否处于活动状态；不在任何保活视图中时恒为 true */
export function useSurfaceActive(): boolean {
  return useContext(SurfaceActiveContext)
}

export interface WorkbenchSurfaceProviderProps {
  api: SurfaceStoreApi
  /** 该视图当前是否活动；由 WorkbenchEditor 计算后传入，不从门控 store 反推 */
  active: boolean
  children: ReactNode
}

/**
 * 保活视图根：把门控 store 叠进 pane store Context（内层组件的
 * useWorkbenchStore 自动读到门控快照），并提供活动状态 Context。
 */
export function WorkbenchSurfaceProvider({ api, active, children }: WorkbenchSurfaceProviderProps): JSX.Element {
  const paneValue = useMemo(() => api as WorkbenchPaneStoreApi, [api])
  return (
    <WorkbenchPaneStoreContext.Provider value={paneValue}>
      <SurfaceActiveContext.Provider value={active}>{children}</SurfaceActiveContext.Provider>
    </WorkbenchPaneStoreContext.Provider>
  )
}
