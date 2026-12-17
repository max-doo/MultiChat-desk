import React, { useEffect, useState, useRef, useCallback } from 'react'
import { useAppStore } from '../store/appStore'
import WebviewCard, { type WebviewCardRef } from '../components/WebviewCard'
import MindmapSidebarView from '../components/MindmapSidebarView'
import CustomContextMenu from '../components/CustomContextMenu'
import { queueMindmapSelection } from '../utils/mindmapSelection'
import { AppIcon } from '../components/icons/AppIcon'

export default function QuickPage(): JSX.Element {
  const { models, registerWebviewRef, unregisterWebviewRef } = useAppStore()
  const [selectedModelId, setSelectedModelId] = useState<string>('')
  const selectedModelIdRef = useRef<string>('')
  const cardRefs = useRef<Map<string, WebviewCardRef>>(new Map())
  const registerPrimaryWebview = useCallback((id: number) => {
    void window.api.quickRegisterPrimaryWebview(id)
  }, [])
  const isDraggingRef = useRef(false)
  const [isPinned, setIsPinned] = useState(false)
  type SidebarMode = 'model' | 'mindmap'
  const MINDMAP_SIDEBAR_ID = '__mindmap__'

  const [sidebarOpen, setSidebarOpen] = useState(false)
  const sidebarOpenRef = useRef(false)
  const [sidebarMode, setSidebarMode] = useState<SidebarMode>('model')
  const sidebarModeRef = useRef<SidebarMode>('model')
  const [isMindmapMounted, setIsMindmapMounted] = useState(false)
  const mindmapRef = useRef<WebviewCardRef | null>(null)
  const quickVisibleRef = useRef(true)
  const [sidebarModelId, setSidebarModelId] = useState('')
  const sidebarModelIdRef = useRef('')
  const [mountedSidebarModels, setMountedSidebarModels] = useState<Set<string>>(new Set())
  const sidebarRefs = useRef<Map<string, WebviewCardRef>>(new Map())
  const sidebarResuming = useRef<Set<string>>(new Set())
  const sidebarTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const pendingSidebarText = useRef<{ id: number; text: string } | null>(null)
  const pendingSequence = useRef(0)
  const activeInjection = useRef<number | null>(null)
  const [injectionRevision, setInjectionRevision] = useState(0)
  const [sidebarError, setSidebarError] = useState('')
  const [sidebarWidth, setSidebarWidth] = useState(420)
  const sidebarWidthRef = useRef(420)
  const resizingSidebar = useRef(false)

  // ── 休眠调度（片段 E，决策 R2）──
  // 快捷窗口当前模型永不休眠；被切走的旧模型 30 秒后真卸载（D1）。
  const HIBERNATE_DELAY_QUICK_MS = 30 * 1000 // 30 秒
  const hibernateTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  // 清理某模型的休眠倒计时
  const clearHibernateTimer = useCallback((modelId: string) => {
    const timer = hibernateTimersRef.current.get(modelId)
    if (timer) {
      clearTimeout(timer)
      hibernateTimersRef.current.delete(modelId)
    }
  }, [])

  // 执行休眠：当前模型保护 —— 定时器触发时再次确认非当前模型，防止竞态
  const executeHibernate = useCallback(async (modelId: string) => {
    if (modelId === selectedModelIdRef.current) {
      console.log(`[QuickPage] ${modelId} 已是当前模型，跳过休眠`)
      return
    }
    const ref = cardRefs.current.get(modelId)
    if (ref && !ref.isHibernated()) {
      console.log(`[QuickPage] 休眠旧模型 webview: ${modelId}`)
      const result = await ref.suspend()
      if (!result.success) {
        console.warn(`[QuickPage] ${modelId} 休眠失败:`, result.error)
      }
    }
  }, [])

  const scheduleHibernate = useCallback((modelId: string) => {
    clearHibernateTimer(modelId)
    const timer = setTimeout(() => {
      void executeHibernate(modelId)
    }, HIBERNATE_DELAY_QUICK_MS)
    hibernateTimersRef.current.set(modelId, timer)
    console.log(`[QuickPage] ${modelId} 休眠倒计时启动: ${HIBERNATE_DELAY_QUICK_MS}ms`)
  }, [clearHibernateTimer, executeHibernate])

  // 唤醒：切回旧模型时立即唤醒
  const wakeModel = useCallback(async (modelId: string) => {
    clearHibernateTimer(modelId)
    const ref = cardRefs.current.get(modelId)
    const store = useAppStore.getState()
    if (ref) {
      if (ref.isHibernated()) {
        console.log(`[QuickPage] 唤醒模型 webview: ${modelId}`)
        const result = await ref.resume()
        if (result.success) {
          store.markWebviewActive(modelId)
          void store.enforceWebviewCapacity()
        } else {
          console.warn(`[QuickPage] ${modelId} 唤醒失败:`, result.error)
        }
      } else {
        store.markWebviewActive(modelId)
      }
    }
  }, [clearHibernateTimer])

  const clearSidebarTimer = useCallback((modelId: string) => {
    const timer = sidebarTimers.current.get(modelId)
    if (timer) clearTimeout(timer)
    sidebarTimers.current.delete(modelId)
  }, [])

  const scheduleSidebarHibernate = useCallback((targetId: string) => {
    if (!targetId) return
    clearSidebarTimer(targetId)
    const timer = setTimeout(() => {
      sidebarTimers.current.delete(targetId)
      if (targetId === MINDMAP_SIDEBAR_ID) {
        if (quickVisibleRef.current && sidebarOpenRef.current && sidebarModeRef.current === 'mindmap') return
        const ref = mindmapRef.current
        if (ref && !ref.isHibernated()) {
          void ref.suspend().then(() => {
            if (quickVisibleRef.current && sidebarOpenRef.current && sidebarModeRef.current === 'mindmap' && ref.isHibernated()) {
              sidebarResuming.current.add(MINDMAP_SIDEBAR_ID)
              void ref.resume().finally(() => {
                sidebarResuming.current.delete(MINDMAP_SIDEBAR_ID)
              })
            }
          })
        }
        return
      }

      if (quickVisibleRef.current && sidebarOpenRef.current && sidebarModeRef.current === 'model' && sidebarModelIdRef.current === targetId) return
      const ref = sidebarRefs.current.get(targetId)
      if (ref && !ref.isHibernated()) {
        void ref.suspend().then(() => {
          if (quickVisibleRef.current && sidebarOpenRef.current && sidebarModeRef.current === 'model' && sidebarModelIdRef.current === targetId && ref.isHibernated()) {
            sidebarResuming.current.add(targetId)
            void ref.resume().finally(() => {
              sidebarResuming.current.delete(targetId)
              setInjectionRevision(value => value + 1)
            })
          }
        })
      }
    }, HIBERNATE_DELAY_QUICK_MS)
    sidebarTimers.current.set(targetId, timer)
  }, [clearSidebarTimer])

  const openSidebar = useCallback(() => {
    sidebarModeRef.current = 'model'
    setSidebarMode('model')
    const modelId = sidebarModelIdRef.current || selectedModelIdRef.current || models[0]?.id
    if (!modelId) return
    sidebarModelIdRef.current = modelId
    setSidebarModelId(modelId)
    setMountedSidebarModels(prev => new Set(prev).add(modelId))
    clearSidebarTimer(modelId)
    sidebarOpenRef.current = true
    setSidebarOpen(true)
    void window.api.quickSetSidebarExpanded(true, sidebarWidthRef.current + 4)
    const ref = sidebarRefs.current.get(modelId)
    if (ref?.isHibernated() && !sidebarResuming.current.has(modelId)) {
      sidebarResuming.current.add(modelId)
      void ref.resume().finally(() => {
        sidebarResuming.current.delete(modelId)
        setInjectionRevision(value => value + 1)
      })
    }
  }, [models, clearSidebarTimer])

  const openMindmapSidebar = useCallback(() => {
    sidebarModeRef.current = 'mindmap'
    setSidebarMode('mindmap')
    setIsMindmapMounted(true)
    clearSidebarTimer(MINDMAP_SIDEBAR_ID)
    sidebarOpenRef.current = true
    setSidebarOpen(true)
    void window.api.quickSetSidebarExpanded(true, sidebarWidthRef.current + 4)
    const ref = mindmapRef.current
    if (ref?.isHibernated() && !sidebarResuming.current.has(MINDMAP_SIDEBAR_ID)) {
      sidebarResuming.current.add(MINDMAP_SIDEBAR_ID)
      void ref.resume().finally(() => {
        sidebarResuming.current.delete(MINDMAP_SIDEBAR_ID)
      })
    }
  }, [clearSidebarTimer])

  const closeSidebar = useCallback(() => {
    const panelWidth = Math.min(sidebarWidthRef.current, Math.max(0, window.innerWidth - 324)) + 4
    sidebarOpenRef.current = false
    setSidebarOpen(false)
    if (sidebarModeRef.current === 'mindmap') {
      scheduleSidebarHibernate(MINDMAP_SIDEBAR_ID)
    } else {
      scheduleSidebarHibernate(sidebarModelIdRef.current)
    }
    void window.api.quickSetSidebarExpanded(false, panelWidth)
  }, [scheduleSidebarHibernate])

  const toggleModelSidebar = useCallback(() => {
    if (sidebarOpen && sidebarMode === 'model') {
      closeSidebar()
    } else {
      const prevMode = sidebarModeRef.current
      if (sidebarOpen && prevMode === 'mindmap') {
        scheduleSidebarHibernate(MINDMAP_SIDEBAR_ID)
      }
      openSidebar()
    }
  }, [sidebarOpen, sidebarMode, closeSidebar, openSidebar, scheduleSidebarHibernate])

  const toggleMindmapSidebar = useCallback(() => {
    if (sidebarOpen && sidebarMode === 'mindmap') {
      closeSidebar()
    } else {
      const prevMode = sidebarModeRef.current
      if (sidebarOpen && prevMode === 'model') {
        scheduleSidebarHibernate(sidebarModelIdRef.current)
      }
      openMindmapSidebar()
    }
  }, [sidebarOpen, sidebarMode, closeSidebar, openMindmapSidebar, scheduleSidebarHibernate])

  const changeSidebarModel = useCallback((modelId: string) => {
    const oldId = sidebarModelIdRef.current
    sidebarModelIdRef.current = modelId
    setSidebarModelId(modelId)
    setMountedSidebarModels(prev => new Set(prev).add(modelId))
    void window.api.storeSet('quickSidebarModelId', modelId)
    clearSidebarTimer(modelId)
    const ref = sidebarRefs.current.get(modelId)
    if (ref?.isHibernated() && !sidebarResuming.current.has(modelId)) {
      sidebarResuming.current.add(modelId)
      void ref.resume().finally(() => {
        sidebarResuming.current.delete(modelId)
        setInjectionRevision(value => value + 1)
      })
    }
    if (oldId && oldId !== modelId) scheduleSidebarHibernate(oldId)
  }, [clearSidebarTimer, scheduleSidebarHibernate])

  useEffect(() => {
    void window.api.storeGet('quickSidebarModelId').then(saved => {
      if (!sidebarOpenRef.current && typeof saved === 'string' && models.some(model => model.id === saved)) {
        sidebarModelIdRef.current = saved
        setSidebarModelId(saved)
      }
    })
  }, [models])

  useEffect(() => {
    void window.api.storeGet('quickSidebarWidth').then(saved => {
      if (typeof saved === 'number' && saved >= 320 && saved <= 1200) {
        sidebarWidthRef.current = saved
        setSidebarWidth(saved)
      }
    })
  }, [])

  useEffect(() => {
    const unsubAsk = window.api.onQuickAskSidebar(({ text }) => {
      if (!text.trim()) return
      pendingSidebarText.current = { id: ++pendingSequence.current, text }
      setSidebarError('')
      if (sidebarModeRef.current === 'mindmap') {
        scheduleSidebarHibernate(MINDMAP_SIDEBAR_ID)
      }
      openSidebar()
      setInjectionRevision(value => value + 1)
    })
    const unsubHidden = window.api.onQuickHidden(() => {
      quickVisibleRef.current = false
      if (sidebarOpenRef.current) {
        if (sidebarModeRef.current === 'mindmap') {
          scheduleSidebarHibernate(MINDMAP_SIDEBAR_ID)
        } else {
          scheduleSidebarHibernate(sidebarModelIdRef.current)
        }
      }
    })
    const unsubShown = window.api.onQuickShown(() => {
      quickVisibleRef.current = true
      if (sidebarOpenRef.current) {
        if (sidebarModeRef.current === 'mindmap') {
          openMindmapSidebar()
        } else {
          openSidebar()
        }
      }
    })
    return () => { unsubAsk(); unsubHidden(); unsubShown() }
  }, [openSidebar, openMindmapSidebar, scheduleSidebarHibernate])

  useEffect(() => window.api.onMindmapSelection(selection => {
    const ref = cardRefs.current.get(selectedModelIdRef.current)
    if (ref?.getWebContentsId() !== selection.webContentsId) { setSidebarError('请在当前主会话中选择文字后加入导图'); return }
    queueMindmapSelection(selection, !sidebarOpenRef.current || sidebarModeRef.current !== 'mindmap')
    openMindmapSidebar()
  }), [openMindmapSidebar])

  useEffect(() => {
    const pending = pendingSidebarText.current
    if (!sidebarOpen || !pending || activeInjection.current === pending.id) return
    activeInjection.current = pending.id
    let cancelled = false
    const inject = async (): Promise<void> => {
      for (let attempt = 0; attempt < 60; attempt++) {
        if (cancelled || !sidebarOpenRef.current || pendingSidebarText.current?.id !== pending.id) break
        const ref = sidebarRefs.current.get(sidebarModelIdRef.current)
        if (ref && !ref.isHibernated() && !sidebarResuming.current.has(sidebarModelIdRef.current)) {
          const existing = await ref.getInputText()
          if (existing.success && pendingSidebarText.current?.id === pending.id) {
            const combined = existing.text ? `${existing.text}\n\n${pending.text}` : pending.text
            const result = await ref.insertText(combined)
            if (result.success) {
              if (pendingSidebarText.current?.id === pending.id) pendingSidebarText.current = null
              setSidebarError('')
              break
            }
          }
        }
        await new Promise(resolve => setTimeout(resolve, 500))
      }
      if (!cancelled && pendingSidebarText.current?.id === pending.id && sidebarOpenRef.current) {
        setSidebarError('文字尚未写入输入框，请点击重试')
      }
      if (activeInjection.current === pending.id) activeInjection.current = null
    }
    void inject()
    return () => { cancelled = true; if (activeInjection.current === pending.id) activeInjection.current = null }
  }, [sidebarOpen, sidebarModelId, injectionRevision])

  // 已挂载的模型集合（只增不减，实现懒加载缓存）
  const [mountedModelIds, setMountedModelIds] = useState<Set<string>>(new Set())

  // 为每个模型生成稳定的 ref 回调：回调身份必须稳定，否则每次渲染 React 都会先以 null 调用旧回调，
  // 触发注销并清掉 activeWebviewTimes，随后再注册，导致 LRU 时间戳被反复重置。
  const cardRefCallbacks = useRef<Map<string, (ref: WebviewCardRef | null) => void>>(new Map())
  const getCardRefCallback = useCallback((modelId: string) => {
    const cached = cardRefCallbacks.current.get(modelId)
    if (cached) return cached
    const callback = (ref: WebviewCardRef | null) => {
      if (ref) {
        cardRefs.current.set(modelId, ref)
        registerWebviewRef(modelId, ref)
      } else {
        const previousRef = cardRefs.current.get(modelId)
        cardRefs.current.delete(modelId)
        if (previousRef) unregisterWebviewRef(modelId, previousRef)
      }
    }
    cardRefCallbacks.current.set(modelId, callback)
    return callback
  }, [registerWebviewRef, unregisterWebviewRef])

  // 获取初始置顶状态
  useEffect(() => {
    if (window.api?.quickGetAlwaysOnTop) {
      window.api.quickGetAlwaysOnTop()
        .then((pinned) => {
          setIsPinned(pinned)
        })
        .catch((err) => {
          console.error('[QuickPage] Failed to get always-on-top state:', err)
        })
    }
  }, [])

  const toggleAlwaysOnTop = async () => {
    if (window.api?.quickSetAlwaysOnTop) {
      const nextState = !isPinned
      try {
        await window.api.quickSetAlwaysOnTop(nextState)
        setIsPinned(nextState)
      } catch (err) {
        console.error('[QuickPage] Failed to set always-on-top state:', err)
      }
    }
  }

  // 窗口拖拽监听
  useEffect(() => {
    let dragFrame: number | null = null
    let dragMovePending = false

    const flushDragMove = () => {
      dragFrame = null
      dragMovePending = false
      if (isDraggingRef.current) {
        window.api.windowDragMove()
      }
    }

    const handlePointerMove = (event: PointerEvent) => {
      if (isDraggingRef.current && (event.buttons & 1) === 0) {
        handlePointerEnd()
        return
      }
      if (!isDraggingRef.current || dragMovePending) return
      dragMovePending = true
      dragFrame = window.requestAnimationFrame(flushDragMove)
    }

    const handlePointerEnd = () => {
      if (!isDraggingRef.current) return
      isDraggingRef.current = false
      dragMovePending = false
      if (dragFrame !== null) {
        window.cancelAnimationFrame(dragFrame)
        dragFrame = null
        window.api.windowDragMove()
      }
      window.api.windowDragEnd()
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerEnd)
    window.addEventListener('pointercancel', handlePointerEnd)
    window.addEventListener('lostpointercapture', handlePointerEnd)

    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerEnd)
      window.removeEventListener('pointercancel', handlePointerEnd)
      window.removeEventListener('lostpointercapture', handlePointerEnd)
      if (dragFrame !== null) {
        window.cancelAnimationFrame(dragFrame)
      }
      if (isDraggingRef.current) {
        window.api.windowDragEnd()
      }
      isDraggingRef.current = false
      dragMovePending = false
      dragFrame = null
    }
  }, [])

  // 卸载时清理所有休眠倒计时，避免卸载后仍触发 suspend
  useEffect(() => {
    return () => {
      for (const [, timer] of hibernateTimersRef.current.entries()) {
        clearTimeout(timer)
      }
      hibernateTimersRef.current.clear()
      for (const timer of sidebarTimers.current.values()) clearTimeout(timer)
      sidebarTimers.current.clear()
    }
  }, [])

  const handleModelChange = async (newModelId: string): Promise<void> => {
    const oldModelId = selectedModelId

    // 1. 立即同步更新 UI 和选中的模型，绝不因任何异步操作或旧 webview 未完成加载而阻塞切换
    setSelectedModelId(newModelId)
    selectedModelIdRef.current = newModelId
    window.api.storeSet('quickModelId', newModelId)

    setMountedModelIds(prev => {
      if (prev.has(newModelId)) return prev
      return new Set(prev).add(newModelId)
    })

    // 休眠调度（片段 E）：唤醒新模型；被切走的旧模型 5 分钟后休眠
    void wakeModel(newModelId)
    if (oldModelId && oldModelId !== newModelId) {
      scheduleHibernate(oldModelId)
    }

    // 2. 异步提取旧 webview 的未发送文本（设置 300ms 超时，防止旧 webview 卡住）
    if (oldModelId && oldModelId !== newModelId) {
      const oldRef = cardRefs.current.get(oldModelId)
      if (oldRef) {
        try {
          const result = await Promise.race([
            oldRef.getInputText(),
            new Promise<{ success: boolean; text?: string }>((r) => setTimeout(() => r({ success: false }), 300))
          ])
          if (result.success && result.text) {
            void oldRef.clearInput()
            const textToCarry = result.text

            // 3. 尝试注入到目标新 webview
            const tryInject = async (attempts = 0): Promise<void> => {
              if (selectedModelIdRef.current !== newModelId || attempts >= 20) return
              const newRef = cardRefs.current.get(newModelId)
              if (newRef) {
                const res = await newRef.insertText(textToCarry)
                if (res.success) {
                  console.log('[QuickPage] 成功携带文本到新模型输入框')
                  return
                }
              }
              await new Promise(r => setTimeout(r, 300))
              return tryInject(attempts + 1)
            }
            void tryInject()
          }
        } catch {
          // 忽略提取异常或超时
        }
      }
    }
  }

  // 加载上次选中的快捷模型 ID
  useEffect(() => {
    window.api.storeGet('quickModelId').then((saved) => {
      if (saved && typeof saved === 'string') {
        setSelectedModelId(saved)
        selectedModelIdRef.current = saved
        setMountedModelIds(prev => new Set(prev).add(saved))
      }
    }).catch(() => {})
  }, [])

  const currentModel = models.find(m => m.id === selectedModelId) || models[0]

  useEffect(() => {
    if (currentModel && !selectedModelId) {
      setSelectedModelId(currentModel.id)
      selectedModelIdRef.current = currentModel.id
      setMountedModelIds(prev => new Set(prev).add(currentModel.id))
    }
  }, [currentModel, selectedModelId])

  // 带重试机制的文本注入（确保 Webview 异步加载完成后能成功注入）
  const injectTextWithRetry = async (prompt: string, maxAttempts = 15): Promise<void> => {
    for (let i = 0; i < maxAttempts; i++) {
      const ref = cardRefs.current.get(selectedModelIdRef.current || currentModel?.id || '')
      if (ref) {
        const res = await ref.insertText(prompt)
        if (res.success) {
          console.log('[QuickPage] 成功注入文本至网页输入框')
          return
        }
      }
      await new Promise(r => setTimeout(r, 500))
    }
    console.warn('[QuickPage] 注入文本超时或失败')
  }

  // 监听全局快捷键注入事件
  useEffect(() => {
    const unsub = window.api.onQuickInject(async ({ text, action }) => {
      if (!text) return
      if (action === 'raw' || action === 'quick') {
        void injectTextWithRetry(text)
        return
      }
      const promptMap: Record<string, string> = {
        summarize: `总结以下内容:\n\n${text}`,
        polish: `润色以下文本，使其更流畅自然:\n\n${text}`,
        translate: `你是一名专业翻译官，如果是英文则翻译成中文，如果是中文则翻译成英文，请忠实翻译以下内容:\n\n${text}`,
        search: `搜索以下内容:\n\n${text}`
      }
      const finalPrompt = promptMap[action] || text
      void injectTextWithRetry(finalPrompt)
    })
    return () => unsub()
  }, [])

  return (
    <div className="h-screen w-screen overflow-hidden p-0 flex">
      <div className="h-full min-w-0 flex-1">
      {models.length > 0 ? (
        <>
          {models.map((model) => {
            // 只渲染已挂载的模型
            if (!mountedModelIds.has(model.id)) return null

            const isActive = model.id === currentModel?.id

            return (
              <div
                key={model.id}
                style={{
                  display: isActive ? 'block' : 'none',
                  width: '100%',
                  height: '100%'
                }}
              >
                <WebviewCard
                  id={model.id}
                  name={model.name}
                  url={model.url}
                  logo={model.logo}
                  enabled={true}
                  slotIndex={0}
                  compact={true}
                  isolated={true}
                  draggableHeader={true}
                  flat={true}
                  onDragStart={() => {
                    isDraggingRef.current = true
                  }}
                  onModelChange={(modelId) => void handleModelChange(modelId)}
                  webviewInstanceId={`quick-main-${model.id}`}
                  onWebviewReady={registerPrimaryWebview}
                  headerActions={
                    <div className="flex items-center gap-2 pl-2 border-l border-gray-200/60 ml-1 no-drag dark:border-white/10">
                      <button
                        type="button"
                        onClick={toggleAlwaysOnTop}
                        className={`w-7 h-7 flex items-center justify-center rounded-full transition-all duration-200 ${
                          isPinned 
                            ? 'text-primary bg-blue-50 hover:bg-blue-100 dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-500/25'
                            : 'text-text-secondary hover:text-text-primary hover:bg-gray-100 dark:hover:bg-white/10 dark:hover:text-text-primary'
                        }`}
                        title={isPinned ? '取消固定' : '固定窗口'}
                      >
                        <AppIcon name="push_pin" size={20} fill={isPinned ? 'currentColor' : 'none'} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void window.api.trayShowMain()}
                        className="text-xs px-2.5 py-1 bg-gray-100 hover:bg-gray-200 border border-gray-200/60 rounded-md text-text-primary transition-all duration-200 flex items-center gap-1 dark:border-white/10 dark:bg-white/10 dark:hover:bg-white/15"
                        title="展开至主窗口"
                      >
                        <AppIcon name="open_in_new" size={12} /> 主界面
                      </button>
                      <button
                        type="button"
                        onClick={toggleMindmapSidebar}
                        className={`w-7 h-7 flex items-center justify-center rounded-full transition-all duration-200 ${
                          sidebarOpen && sidebarMode === 'mindmap'
                            ? 'text-primary bg-blue-50 hover:bg-blue-100 dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-500/25'
                            : 'text-text-secondary hover:text-text-primary hover:bg-gray-100 dark:hover:bg-white/10 dark:hover:text-text-primary'
                        }`}
                        title="思维导图"
                        aria-label="思维导图"
                      >
                        <AppIcon name="diagram_flow_horizontal" size={20} />
                      </button>
                      <button
                        type="button"
                        onClick={toggleModelSidebar}
                        className={`w-7 h-7 flex items-center justify-center rounded-full transition-all duration-200 ${
                          sidebarOpen && sidebarMode === 'model'
                            ? 'text-primary bg-blue-50 hover:bg-blue-100 dark:bg-blue-500/15 dark:text-blue-300 dark:hover:bg-blue-500/25'
                            : 'text-text-secondary hover:text-text-primary hover:bg-gray-100 dark:hover:bg-white/10 dark:hover:text-text-primary'
                        }`}
                        title={sidebarOpen && sidebarMode === 'model' ? '收起侧边栏' : '展开侧边栏'}
                        aria-label={sidebarOpen && sidebarMode === 'model' ? '收起侧边栏' : '展开侧边栏'}
                      >
                        <AppIcon name={sidebarOpen && sidebarMode === 'model' ? 'right_panel_close' : 'right_panel_open'} size={20} />
                      </button>
                      <button
                        type="button"
                        onClick={() => void window.api.quickHide()}
                        className="w-7 h-7 flex items-center justify-center text-text-secondary hover:text-red-500 hover:bg-red-50 rounded-full transition-all duration-200 dark:hover:bg-red-500/15 dark:hover:text-red-300"
                        title="关闭"
                        aria-label="关闭"
                      >
                        <AppIcon name="close" size={20} />
                      </button>
                    </div>
                  }
                  ref={getCardRefCallback(model.id)}
                />
              </div>
            )
          })}
        </>
      ) : (
        <div className="flex items-center justify-center h-full text-text-secondary text-sm">
          暂无可用模型配置
        </div>
      )}
      </div>
      {(mountedSidebarModels.size > 0 || isMindmapMounted) && (
        <>
          {sidebarOpen && <div
            className="w-1 shrink-0 bg-gray-200 hover:bg-blue-300 cursor-col-resize dark:bg-white/10 dark:hover:bg-blue-500/60"
            onPointerDown={event => { resizingSidebar.current = true; event.currentTarget.setPointerCapture(event.pointerId) }}
            onPointerMove={event => {
              if (resizingSidebar.current) {
                const maxAvailable = Math.max(320, window.innerWidth - 324)
                const width = Math.max(320, Math.min(1200, Math.min(maxAvailable, window.innerWidth - event.clientX)))
                sidebarWidthRef.current = width
                setSidebarWidth(width)
              }
            }}
            onPointerUp={() => { resizingSidebar.current = false; void window.api.storeSet('quickSidebarWidth', sidebarWidthRef.current) }}
            onLostPointerCapture={() => { resizingSidebar.current = false }}
            title="拖动调整侧边栏宽度"
          />}
          <div className={`h-full min-w-0 shrink-0 ${sidebarOpen ? 'border-l border-gray-200 dark:border-white/10' : 'hidden'}`} style={sidebarOpen ? { width: sidebarWidth, maxWidth: 'calc(100% - 324px)' } : undefined}>
            {/* 副模型区域 */}
            <div className="h-full" style={{ display: sidebarMode === 'model' ? 'block' : 'none' }}>
              {sidebarError && (
                <div className="absolute right-2 top-14 z-30 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 flex items-center gap-2 shadow-sm dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200">
                  <span>{sidebarError}</span>
                  <button type="button" onClick={() => { setSidebarError(''); setInjectionRevision(value => value + 1) }} className="underline">重试</button>
                </div>
              )}
              {models.map(model => {
                if (!mountedSidebarModels.has(model.id)) return null
                return (
                  <div key={model.id} className="h-full" style={{ display: model.id === sidebarModelId ? 'block' : 'none' }}>
                    <WebviewCard
                      id={model.id}
                      name={model.name}
                      url={model.url}
                      logo={model.logo}
                      enabled={true}
                      slotIndex={1}
                      compact={true}
                      isolated={true}
                      flat={true}
                      draggableHeader={true}
                      onDragStart={() => {
                        isDraggingRef.current = true
                      }}
                      webviewInstanceId={`quick-sidebar-${model.id}`}
                      onModelChange={changeSidebarModel}
                      headerActions={
                        <button type="button" onClick={closeSidebar} className="w-7 h-7 rounded-full text-text-secondary hover:text-red-500 hover:bg-red-50 flex items-center justify-center dark:hover:bg-red-500/15 dark:hover:text-red-300" title="收起侧边栏" aria-label="收起侧边栏">
                          <AppIcon name="close" size={16} />
                        </button>
                      }
                      ref={ref => {
                        if (ref) sidebarRefs.current.set(model.id, ref)
                        else sidebarRefs.current.delete(model.id)
                      }}
                    />
                  </div>
                )
              })}
            </div>

            {/* 思维导图区域（支持本地/在线双模与双视图） */}
            {isMindmapMounted && (
              <div className="h-full flex flex-col" style={{ display: sidebarMode === 'mindmap' ? 'flex' : 'none' }}>
                <MindmapSidebarView
                  instancePrefix="quick"
                  conversationSource={currentModel ? { id: currentModel.id, name: currentModel.name, getRef: () => cardRefs.current.get(currentModel.id) } : undefined}
                  mindmapRef={mindmapRef}
                  onClose={closeSidebar}
                  draggableHeader={true}
                  onDragStart={() => {
                    isDraggingRef.current = true
                  }}
                />
              </div>
            )}
          </div>
        </>
      )}
      <CustomContextMenu />
    </div>
  )
}

