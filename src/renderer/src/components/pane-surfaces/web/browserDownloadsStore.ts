// 浏览器面板下载状态的全局共享快照（P1-2）
//
// 三个宿主（自由面板/侧边槽位/编辑区）的下载按钮消费同一份主进程数据：
// 模块级单例订阅 browser-downloads:changed，经 useSyncExternalStore 分发，
// 避免每个宿主重复挂 IPC 监听。首订阅时拉一次全量 list 补齐启动前的下载。
// 跃迁事件（started / instant-completed / completed / failed）在模块级单例内对比前后快照，
// 与 React StrictMode 双挂载隔离，并严格屏蔽初始 list() 水合时的历史误弹。
import { useSyncExternalStore } from 'react'
import type {
  BrowserDownloadItem,
  BrowserDownloadState,
  BrowserDownloadsChangedEvent
} from '../../../../../shared/types/browserDownloads'

export type BrowserDownloadTransitionKind = 'started' | 'instant-completed' | 'completed' | 'failed'

export interface BrowserDownloadTransition {
  kind: BrowserDownloadTransitionKind
  item: BrowserDownloadItem
  seq: number
}

let snapshot: BrowserDownloadsChangedEvent = { items: [], everHadDownloads: false }
const listeners = new Set<() => void>()
const transitionListeners = new Set<(event: BrowserDownloadTransition) => void>()
const prevStatesById = new Map<string, BrowserDownloadState>()
let receivedLivePush = false
let transitionSeq = 0
let ipcSubscribed = false

function syncPrevStates(items: BrowserDownloadItem[]): void {
  prevStatesById.clear()
  for (const item of items) {
    prevStatesById.set(item.id, item.state)
  }
}

function collectTransitions(items: BrowserDownloadItem[]): BrowserDownloadTransition[] {
  const transitions: BrowserDownloadTransition[] = []
  // items 按新→旧倒序存放；从旧到新收集，使最新的跃迁最后触达（置顶显示）
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    const prev = prevStatesById.get(item.id)
    let kind: BrowserDownloadTransitionKind | null = null
    if (prev === undefined) {
      if (item.state === 'progressing') kind = 'started'
      else if (item.state === 'completed') kind = 'instant-completed'
      else if (item.state === 'interrupted') kind = 'failed'
    } else if (prev === 'progressing') {
      if (item.state === 'completed') kind = 'completed'
      else if (item.state === 'interrupted') kind = 'failed'
    }
    if (kind) {
      transitionSeq += 1
      transitions.push({ kind, item, seq: transitionSeq })
    }
  }
  return transitions
}

function emit(next: BrowserDownloadsChangedEvent, detectTransitions: boolean): void {
  const transitions = detectTransitions ? collectTransitions(next.items) : []
  syncPrevStates(next.items)
  snapshot = next
  for (const listener of listeners) listener()
  for (const transition of transitions) {
    for (const listener of transitionListeners) listener(transition)
  }
}

function ensureIpcSubscription(): void {
  if (ipcSubscribed) return
  ipcSubscribed = true
  window.api.onBrowserDownloadsChanged((event) => {
    receivedLivePush = true
    emit(event, true)
  })
  // 启动早期（首订阅前）发生的下载用全量 list 静默补齐，不触发弹窗跃迁
  void window.api.browserDownloads
    .list()
    .then((result) => {
      if (receivedLivePush) return
      if (result?.success && result.data) emit(result.data, false)
    })
    .catch(() => undefined)
}

function subscribe(listener: () => void): () => void {
  ensureIpcSubscription()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getSnapshot(): BrowserDownloadsChangedEvent {
  return snapshot
}

export function useBrowserDownloadsState(): BrowserDownloadsChangedEvent {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

export function subscribeDownloadTransitions(
  listener: (event: BrowserDownloadTransition) => void
): () => void {
  ensureIpcSubscription()
  transitionListeners.add(listener)
  return () => {
    transitionListeners.delete(listener)
  }
}
