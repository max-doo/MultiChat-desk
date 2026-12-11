// Web AI 侧边栏 Webview 生命周期 hook：保活挂载、休眠/唤醒调度、就绪等待、
// 任务串行化、preserved url/draft 恢复、activity 计数与 dispose 清理。
//
// 跨 concern 边界约定：上传忙碌状态（uploading lock）由宿主显式经 isUploadBusy 传入，
// 本 hook 不读取任何上传模块的内部状态；会话导航进行中的平台标记由本 hook 持有
// （conversationPlatformRef）并随返回值暴露给宿主的导航效应写入。

import { useRef, useEffect, useState, useCallback } from 'react'
import { useAppStore, type ModelConfig } from '../../../store/appStore'
import type { WebviewCardRef } from '../../WebviewCard'
import { generateWorkbenchLifecycleStateScript } from '../../../../../shared/utils/webviewScripts'
import { defaultSelectors } from '../../../../../shared/config/selectors'
import { unregisterSidebarWcId } from '../workbenchAiEvents'

/** 工作台离开前台后的交互宽限；到点仍忙时会重新排期。 */
const SIDEBAR_HIBERNATE_GRACE_MS = 30_000
/** 页面持续处于未就绪（加载失败/未登录态等）时允许休眠的宽限期。 */
const SIDEBAR_NOT_READY_GRACE_MS = 60_000
/** 休眠恢复后等待页面和输入框重新就绪，避免紧接着的上传/注入落在加载中的页面。 */
const SIDEBAR_RESUME_READY_TIMEOUT_MS = 30_000

type SidebarLifecyclePhase = 'live' | 'scheduled' | 'suspending' | 'suspended' | 'resuming'

interface SidebarLifecycleEntry {
  phase: SidebarLifecyclePhase
  timer: ReturnType<typeof setTimeout> | null
  queue: Promise<void>
  desiredLive: boolean
}

function enqueueSidebarLifecycleTask<T>(
  entry: SidebarLifecycleEntry,
  task: () => Promise<T>
): Promise<T> {
  const result = entry.queue.then(task, task)
  entry.queue = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

/** 等 React 把 WebviewCard 的最新 isHibernated/actions 提交到 ref 后再继续操作。 */
function waitForSidebarCommit(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

export interface UseWebAiLifecycleParams {
  /** 面板实例 id（panel.id）：ref 回调闭包的记忆化键域 */
  slotId: string
  isActive: boolean
  visible: boolean
  /** 当前解析出的平台模型（panel.platform 缺失时宿主已回落首个可用模型） */
  currentModel: ModelConfig | undefined
  availableModels: ModelConfig[]
  /** 跨 concern 显式输入：任意上传锁存活即视为忙碌（原始语义不看 staleness） */
  isUploadBusy: () => boolean
}

export interface WebAiLifecycleApi {
  mountedSidebarModels: Set<string>
  sidebarRefs: React.MutableRefObject<Map<string, WebviewCardRef>>
  registeredWcIdsRef: React.MutableRefObject<Map<string, number>>
  currentModelIdRef: React.MutableRefObject<string | null>
  conversationPlatformRef: React.MutableRefObject<string | null>
  getCardRefCallback: (modelId: string, governorKey: string) => (ref: WebviewCardRef | null) => void
  ensureSidebarLive: (modelId: string) => Promise<WebviewCardRef | null>
  beginSidebarActivity: (modelId: string) => void
  endSidebarActivity: (modelId: string) => void
  restorePreservedState: (modelId: string) => Promise<void>
}

export function useWebAiLifecycle({
  slotId,
  isActive,
  visible,
  currentModel,
  availableModels,
  isUploadBusy
}: UseWebAiLifecycleParams): WebAiLifecycleApi {
  const currentModelId = currentModel?.id ?? ''
  // 多平台保活挂载（还原槽位时代语义）：访问过的平台各挂一张 WebviewCard、display 切换，
  // 非当前平台由 hibernate reconcile 挂起（快照保 URL/草稿/滚动，温备恢复）；
  // 面板 React 树永不卸载，成本治理由 suspend 承担而非 unmount。
  const [visitedModels, setVisitedModels] = useState<Set<string>>(() => new Set(currentModelId ? [currentModelId] : []))
  if (currentModelId && !visitedModels.has(currentModelId)) {
    setVisitedModels((prev) => {
      if (prev.has(currentModelId)) return prev
      const next = new Set(prev)
      next.add(currentModelId)
      return next
    })
  }
  const mountedSidebarModels = visitedModels

  const sidebarRefs = useRef<Map<string, WebviewCardRef>>(new Map())
  const registeredWcIdsRef = useRef<Map<string, number>>(new Map())
  const lifecycleEntriesRef = useRef<Map<string, SidebarLifecycleEntry>>(new Map())
  const preservedStateRef = useRef<Map<string, { url?: string; draft?: string }>>(new Map())
  const notReadySinceRef = useRef<Map<string, number>>(new Map())
  const mountedSidebarModelsRef = useRef(mountedSidebarModels)
  const activityCountsRef = useRef<Map<string, number>>(new Map())
  const isActiveRef = useRef(isActive)
  const visibleRef = useRef(visible)
  const windowVisibleRef = useRef(true)
  const currentModelIdRef = useRef(currentModel?.id ?? null)
  const conversationPlatformRef = useRef<string | null>(null)
  const disposedRef = useRef(false)
  // 多平台挂载下各卡的最近 attach 引用（ref 回调 detach 时序用，见渲染区注释）
  const lastRefs = useRef<Map<string, WebviewCardRef>>(new Map())

  mountedSidebarModelsRef.current = mountedSidebarModels
  isActiveRef.current = isActive
  visibleRef.current = visible
  currentModelIdRef.current = currentModel?.id ?? null

  // ref 回调按 modelId 记忆化（P1 修复）：内联箭头每次渲染 identity 变化会触发
  // React detach(null)+reattach 冲刷注册表——webviewRefs 双写、activeWebviewTimes
  // 被渲染频率刷新（LRU 淘汰序失真）、wcId 注销后无补偿丢失。
  // 回调闭包依赖全部稳定（slotId=panel.id、governorKey 由 panelId+modelId 派生、
  // 各 ref 容器/注册函数为模块级或 store 级），一个 modelId 终生一个回调实例。
  const cardRefCallbacksRef = useRef<Map<string, (ref: WebviewCardRef | null) => void>>(new Map())
  const getCardRefCallback = useCallback(
    (modelId: string, governorKey: string): ((ref: WebviewCardRef | null) => void) => {
      const cached = cardRefCallbacksRef.current.get(modelId)
      if (cached) return cached
      const callback = (ref: WebviewCardRef | null): void => {
        // detach（null）先于 effect cleanup 且携带旧对象引用，注册/注销必须在这里做；
        // 多平台各卡独立键，lastRefs 按 modelId 跟踪最近 attach 对象
        const previous = lastRefs.current.get(modelId)
        if (ref === null) {
          sidebarRefs.current.delete(modelId)
          if (previous) {
            lastRefs.current.delete(modelId)
            useAppStore.getState().unregisterWebviewRef(governorKey, previous)
          }
          const oldWcId = registeredWcIdsRef.current.get(modelId)
          if (oldWcId) {
            registeredWcIdsRef.current.delete(modelId)
            unregisterSidebarWcId(oldWcId)
          }
          return
        }
        sidebarRefs.current.set(modelId, ref)
        lastRefs.current.set(modelId, ref)
        useAppStore.getState().registerWebviewRef(governorKey, ref)
        // LRU 时间戳只在首次 attach 写入：reattach（深度休眠摘除后 remount）
        // 也算新的用户可见活动，但渲染频率绝不能驱动它
        if (!previous) {
          useAppStore.getState().activeWebviewTimes.set(governorKey, Date.now())
        }
      }
      cardRefCallbacksRef.current.set(modelId, callback)
      return callback
    },
    [slotId]
  )

  const getLifecycleEntry = useCallback((modelId: string): SidebarLifecycleEntry => {
    const existing = lifecycleEntriesRef.current.get(modelId)
    if (existing) return existing
    const entry: SidebarLifecycleEntry = {
      phase: 'live',
      timer: null,
      queue: Promise.resolve(),
      desiredLive: true
    }
    lifecycleEntriesRef.current.set(modelId, entry)
    return entry
  }, [])

  const restorePreservedState = useCallback(
    async (modelId: string): Promise<void> => {
      const preserved = preservedStateRef.current.get(modelId)
      if (!preserved) return
      const ref = sidebarRefs.current.get(modelId)
      if (!ref) return
      const modelUrl = availableModels.find((m) => m.id === modelId)?.url
      if (
        preserved.url &&
        preserved.url !== modelUrl &&
        !preserved.url.startsWith('about:blank') &&
        !preserved.url.startsWith('chrome-error://')
      ) {
        const targetUrl = preserved.url
        preserved.url = undefined
        try {
          if (ref.getCurrentUrl() !== targetUrl) {
            ref.loadURL(targetUrl)
            return
          }
        } catch {
          // ignore
        }
      } else {
        preserved.url = undefined
      }

      const draft = preserved.draft
      if (!draft) {
        preservedStateRef.current.delete(modelId)
        return
      }
      preserved.draft = undefined
      preservedStateRef.current.delete(modelId)

      for (let attempt = 0; attempt < 15; attempt++) {
        if (disposedRef.current) return
        const latestRef = sidebarRefs.current.get(modelId)
        if (!latestRef || latestRef.isHibernated()) return
        if (latestRef.isReady()) {
          try {
            const res = await latestRef.insertText(draft)
            if (res.success) return
          } catch {
            // retry while editor initializes
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
    },
    [availableModels]
  )

  const isSidebarSurfaceActive = useCallback((modelId: string): boolean => {
    return (
      windowVisibleRef.current &&
      isActiveRef.current &&
      visibleRef.current &&
      currentModelIdRef.current === modelId
    )
  }, [])

  const ensureSidebarLive = useCallback(
    async (modelId: string): Promise<WebviewCardRef | null> => {
      const entry = getLifecycleEntry(modelId)
      entry.desiredLive = true
      if (entry.timer) {
        clearTimeout(entry.timer)
        entry.timer = null
      }
      return enqueueSidebarLifecycleTask(entry, async () => {
        if (disposedRef.current) return null
        let ref = sidebarRefs.current.get(modelId)
        for (let wait = 0; !ref && wait < 20 && !disposedRef.current; wait++) {
          await new Promise((resolve) => setTimeout(resolve, 16))
          ref = sidebarRefs.current.get(modelId)
        }
        if (!ref) return null

        if (ref.isHibernated()) {
          entry.phase = 'resuming'
          console.log(`[workbench-lifecycle] resume ${modelId}`)
          const result = await ref.resume()
          await waitForSidebarCommit()
          ref = sidebarRefs.current.get(modelId)
          if (!result.success && ref?.isHibernated()) {
            entry.phase = 'suspended'
            console.warn(`[workbench-lifecycle] resume failed ${modelId}:`, result.error)
            return null
          }
          preservedStateRef.current.delete(modelId)
        }

        const deadline = Date.now() + SIDEBAR_RESUME_READY_TIMEOUT_MS
        while (!disposedRef.current && Date.now() < deadline) {
          ref = sidebarRefs.current.get(modelId)
          if (!ref) return null
          if (ref.isReady()) {
            entry.phase = 'live'
            return ref
          }
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        if (disposedRef.current) return null
        ref = sidebarRefs.current.get(modelId)
        entry.phase = ref?.isHibernated() ? 'suspended' : 'live'
        console.warn(`[workbench-lifecycle] ready timeout ${modelId}`)
        return null
      })
    },
    [getLifecycleEntry]
  )

  const attemptSidebarSuspendRef = useRef<(modelId: string) => Promise<void>>(async () => undefined)

  const scheduleSidebarSuspend = useCallback(
    (modelId: string): void => {
      if (disposedRef.current) return
      const entry = getLifecycleEntry(modelId)
      entry.desiredLive = false
      if (entry.timer) clearTimeout(entry.timer)
      entry.timer = null
      if (entry.phase === 'suspended') {
        return
      }
      if (entry.phase !== 'suspending' && entry.phase !== 'resuming') entry.phase = 'scheduled'
      entry.timer = setTimeout(() => {
        entry.timer = null
        void attemptSidebarSuspendRef.current(modelId)
      }, SIDEBAR_HIBERNATE_GRACE_MS)
    },
    [getLifecycleEntry]
  )

  const isSidebarPageBusy = useCallback(async (modelId: string): Promise<boolean> => {
    if ((activityCountsRef.current.get(modelId) || 0) > 0) return true
    if (isUploadBusy() || conversationPlatformRef.current === modelId) return true
    const ref = sidebarRefs.current.get(modelId)
    if (!ref) return false
    if (ref.isHibernated()) return false
    const webview = ref.getWebview()
    const selectors = defaultSelectors.models[modelId]
    if (!webview || !selectors) return false
    try {
      const state = (await webview.executeJavaScript(
        generateWorkbenchLifecycleStateScript(selectors, modelId)
      )) as { ready?: boolean; busy?: boolean; reason?: string } | null
      if (!state) return true
      if (state.busy === true) {
        notReadySinceRef.current.delete(modelId)
        console.log(`[workbench-lifecycle] keep ${modelId}: ${state.reason || 'busy'}`)
        return true
      }
      if (state.ready === true) {
        notReadySinceRef.current.delete(modelId)
        return false
      }
      if (state.reason === 'auth-wall') {
        notReadySinceRef.current.delete(modelId)
        console.log(`[workbench-lifecycle] hibernate ${modelId}: auth-wall`)
        return false
      }
      const now = Date.now()
      const firstAt = notReadySinceRef.current.get(modelId)
      if (firstAt === undefined) {
        notReadySinceRef.current.set(modelId, now)
        console.log(`[workbench-lifecycle] keep ${modelId}: ${state.reason || 'not-ready'} (grace)`)
        return true
      }
      if (now - firstAt < SIDEBAR_NOT_READY_GRACE_MS) {
        return true
      }
      notReadySinceRef.current.delete(modelId)
      console.log(`[workbench-lifecycle] hibernate ${modelId}: long not-ready`)
      return false
    } catch (error) {
      const now = Date.now()
      const firstAt = notReadySinceRef.current.get(modelId)
      if (firstAt === undefined) {
        notReadySinceRef.current.set(modelId, now)
        console.log(`[workbench-lifecycle] keep ${modelId}: state check failed (grace)`, error)
        return true
      }
      if (now - firstAt < SIDEBAR_NOT_READY_GRACE_MS) {
        return true
      }
      notReadySinceRef.current.delete(modelId)
      console.log(`[workbench-lifecycle] hibernate ${modelId}: state check repeatedly failed`)
      return false
    }
  }, [isUploadBusy])

  const attemptSidebarSuspend = useCallback(
    async (modelId: string): Promise<void> => {
      if (disposedRef.current) return
      const entry = getLifecycleEntry(modelId)
      if (entry.phase === 'suspended') return
      if (entry.desiredLive || isSidebarSurfaceActive(modelId)) {
        void ensureSidebarLive(modelId)
        return
      }
      if (entry.phase === 'suspending' || entry.phase === 'resuming') {
        scheduleSidebarSuspend(modelId)
        return
      }
      if (!sidebarRefs.current.get(modelId)) return

      if (await isSidebarPageBusy(modelId)) {
        scheduleSidebarSuspend(modelId)
        return
      }
      if (
        disposedRef.current ||
        entry.desiredLive ||
        isSidebarSurfaceActive(modelId)
      ) {
        if (!disposedRef.current) void ensureSidebarLive(modelId)
        return
      }

      const suspended = await enqueueSidebarLifecycleTask(entry, async (): Promise<boolean> => {
        if (
          disposedRef.current ||
          entry.desiredLive ||
          isSidebarSurfaceActive(modelId)
        ) return false
        const ref = sidebarRefs.current.get(modelId)
        if (!ref) return false
        if (ref.isHibernated()) {
          entry.phase = 'suspended'
          return true
        }
        entry.phase = 'suspending'
        console.log(`[workbench-lifecycle] suspend ${modelId}`)
        const result = await ref.suspend()
        await waitForSidebarCommit()
        const success = result.success || result.error === 'Already hibernated'
        entry.phase = success ? 'suspended' : 'live'
        if (result.success) {
          preservedStateRef.current.set(modelId, {
            url: result.savedUrl,
            draft: result.savedDraft
          })
        } else if (!success) {
          console.warn(`[workbench-lifecycle] suspend failed ${modelId}:`, result.error)
        }
        return success
      })

      if (disposedRef.current) return
      if (entry.desiredLive || isSidebarSurfaceActive(modelId)) {
        void ensureSidebarLive(modelId)
      } else if (suspended) {
        // 休眠即终态：面板实例永不卸载（销毁除外），快照保留 URL/草稿/滚动，
        // 切回时温备恢复；旧的闲置卸载路径随单容器 CSS 排序架构退场。
      } else if (entry.phase === 'live') {
        scheduleSidebarSuspend(modelId)
      }
    },
    [
      ensureSidebarLive,
      getLifecycleEntry,
      isSidebarPageBusy,
      isSidebarSurfaceActive,
      scheduleSidebarSuspend
    ]
  )
  attemptSidebarSuspendRef.current = attemptSidebarSuspend

  const reconcileSidebarLifecycles = useCallback((): void => {
    if (disposedRef.current) return
    for (const modelId of mountedSidebarModelsRef.current) {
      if (isSidebarSurfaceActive(modelId)) {
        void ensureSidebarLive(modelId)
      } else {
        scheduleSidebarSuspend(modelId)
      }
    }
  }, [ensureSidebarLive, isSidebarSurfaceActive, scheduleSidebarSuspend])

  const beginSidebarActivity = useCallback((modelId: string): void => {
    activityCountsRef.current.set(modelId, (activityCountsRef.current.get(modelId) || 0) + 1)
  }, [])

  const endSidebarActivity = useCallback(
    (modelId: string): void => {
      const current = activityCountsRef.current.get(modelId) || 0
      if (current <= 1) activityCountsRef.current.delete(modelId)
      else activityCountsRef.current.set(modelId, current - 1)
      if (disposedRef.current) return
      if (isSidebarSurfaceActive(modelId)) void ensureSidebarLive(modelId)
      else scheduleSidebarSuspend(modelId)
    },
    [ensureSidebarLive, isSidebarSurfaceActive, scheduleSidebarSuspend]
  )

  // 保活边界（面板实例 redesign）：面板 React 树创建后永不卸载（销毁除外），
  // 侧边栏整体折叠只是 display 切换——成本治理由 hibernate reconcile 承担：
  // visible=false（缓存/非激活/折叠）即挂起 webview（快照保 URL/草稿/滚动），
  // 切回时温备恢复。旧「折叠宽限期后卸载主体」与「闲置 10 分钟卸载」路径整体退场。

  useEffect(() => {
    mountedSidebarModelsRef.current = mountedSidebarModels
    reconcileSidebarLifecycles()
  }, [mountedSidebarModels, reconcileSidebarLifecycles])

  useEffect(() => {
    reconcileSidebarLifecycles()
  }, [isActive, visible, currentModel?.id, reconcileSidebarLifecycles])

  useEffect(() => {
    const off = window.api.onWindowVisibility((visible) => {
      windowVisibleRef.current = visible
      reconcileSidebarLifecycles()
    })
    return off
  }, [reconcileSidebarLifecycles])

  useEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
      for (const wcId of registeredWcIdsRef.current.values()) {
        unregisterSidebarWcId(wcId)
      }
      registeredWcIdsRef.current.clear()
      for (const entry of lifecycleEntriesRef.current.values()) {
        if (entry.timer) clearTimeout(entry.timer)
        entry.timer = null
      }
      lifecycleEntriesRef.current.clear()
      notReadySinceRef.current.clear()
      activityCountsRef.current.clear()
    }
  }, [])

  return {
    mountedSidebarModels,
    sidebarRefs,
    registeredWcIdsRef,
    currentModelIdRef,
    conversationPlatformRef,
    getCardRefCallback,
    ensureSidebarLive,
    beginSidebarActivity,
    endSidebarActivity,
    restorePreservedState
  }
}
