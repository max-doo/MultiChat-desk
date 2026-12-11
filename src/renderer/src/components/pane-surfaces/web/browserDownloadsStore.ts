// 浏览器面板下载状态的全局共享快照（P1-2）
//
// 三个宿主（自由面板/侧边槽位/编辑区）的下载按钮消费同一份主进程数据：
// 模块级单例订阅 browser-downloads:changed，经 useSyncExternalStore 分发，
// 避免每个宿主重复挂 IPC 监听。首订阅时拉一次全量 list 补齐启动前的下载。
import { useSyncExternalStore } from 'react'
import type { BrowserDownloadsChangedEvent } from '../../../../../shared/types/browserDownloads'

let snapshot: BrowserDownloadsChangedEvent = { items: [], everHadDownloads: false }
const listeners = new Set<() => void>()
let ipcSubscribed = false

function emit(next: BrowserDownloadsChangedEvent): void {
  snapshot = next
  for (const listener of listeners) listener()
}

function ensureIpcSubscription(): void {
  if (ipcSubscribed) return
  ipcSubscribed = true
  window.api.onBrowserDownloadsChanged((event) => emit(event))
  // 启动早期（首订阅前）发生的下载用全量 list 补齐
  void window.api.browserDownloads
    .list()
    .then((result) => {
      if (result?.success && result.data) emit(result.data)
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
