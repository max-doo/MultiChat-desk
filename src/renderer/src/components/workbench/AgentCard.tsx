import { memo, useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { useAppStore, DEEP_RESEARCH_SUPPORTED_MODEL_IDS, IMAGE_GENERATION_SUPPORTED_MODEL_IDS } from '../../store/appStore'
import agentAvatar from '../../assets/logos/agent.png'
import { useWorkbenchStore } from '../../store/workbenchStore'
import {
  useAgentSessionStore,
  useAgentSessionApi,
  useAgentWorkspacePath,
  useAgentWorkspaceSnapshot,
  useGlobalPendingApprovalsStore,
  approvalSessionIdOf,
  reportSessionViewed
} from '../../store/agentSessionStore'
import CustomDropdown, { type DropdownOption } from '../CustomDropdown'
import { AppIcon } from '../icons/AppIcon'
import { AgentComposer } from './agent/AgentComposer'
import { AgentReplySelectionCapsule } from './agent/AgentReplySelectionCapsule'
import { AgentTranscript } from './agent/AgentTranscript'
import { AgentHistoryMenu, type AgentHistoryMenuHandle } from './agent/AgentHistoryMenu'
import {
  AgentRunControls,
  type AgentApprovalReturnOrigin,
  type AgentForkToastState,
  type AgentRewindAnalysis
} from './agent/AgentRunControls'
import { AgentOverlayHost } from './agent/AgentOverlayHost'
import type { BackgroundApprovalGroup } from './agent/BackgroundApprovalBanner'
import { baseName, normalizePath } from './agent/agentRenderUtils'
import type { LightboxImageItem } from './WorkbenchImageLightbox'
import { MC_MARKDOWN_BLOCK_MIME } from './markdown/blockDragState'
import type { AgentApprovalRequest, AgentQueuedMessage } from '../../types/agent'

const EMPTY_QUEUED: readonly AgentQueuedMessage[] = []
const EMPTY_OPTIMISTIC_QUEUED: readonly (AgentQueuedMessage & { id: string })[] = []

interface AgentCardProps {
  isVisible?: boolean
  onModelChange?: (modelId: string) => void
  headerActions?: React.ReactNode
  /** 头部最左侧注入区（知识库槽位化 redesign：类型徽章注入位） */
  headerLeading?: React.ReactNode
  /** 知识库槽位紧凑头部：单行 42px 起始；窄面板含会话标题时标题独占第二行 */
  kbCompactHeader?: boolean
  /** 隐藏顶栏模型切换下拉（自由工作台 agent 面板与网页 AI 已按类型分离，禁止跨类切换） */
  hideModelSwitcher?: boolean
  /** 顶栏空白区 pointerdown 钩子（自由工作台拖拽排布热区）；按钮等交互元素由拖拽引擎自行排除 */
  onHeaderPointerDown?: (event: React.PointerEvent) => void
  /** 顶栏空白区双击钩子（自由工作台双击最大化） */
  onHeaderDoubleClick?: (event: React.MouseEvent) => void
}


function AgentCard({
  isVisible = true,
  onModelChange,
  headerActions,
  headerLeading,
  kbCompactHeader = false,
  hideModelSwitcher = false,
  onHeaderPointerDown,
  onHeaderDoubleClick
}: AgentCardProps): JSX.Element {
  const models = useAppStore((s) => s.models)
  const workspacePath = useAgentWorkspacePath()
  const workspaceSnapshot = useAgentWorkspaceSnapshot()
  // 建议项与胶囊同规则：仅同 vault 的当前文档才出现在快捷提示里
  const activeFilePath =
    workspacePath &&
    workspaceSnapshot.workspacePath &&
    normalizePath(workspaceSnapshot.workspacePath) === normalizePath(workspacePath)
      ? workspaceSnapshot.activeFilePath
      : null
  const setWorkspaceFolder = useWorkbenchStore((s) => s.setWorkspaceFolder)
  const workspaceExplicitlyBound = useAgentSessionStore((s) => s.workspaceExplicitlyBound)

  const messages = useAgentSessionStore((s) => s.messages)
  const isRunning = useAgentSessionStore((s) => s.isRunning)
  const isCompacting = useAgentSessionStore((s) => s.isCompacting)
  const queuedSteering = useAgentSessionStore((s) =>
    s.currentSessionId ? s.queuedSteering[s.currentSessionId] ?? EMPTY_QUEUED : EMPTY_QUEUED
  )
  const queuedFollowUp = useAgentSessionStore((s) =>
    s.currentSessionId ? s.queuedFollowUp[s.currentSessionId] ?? EMPTY_QUEUED : EMPTY_QUEUED
  )
  const optimisticQueued = useAgentSessionStore((s) =>
    s.currentSessionId ? s.optimisticQueued[s.currentSessionId] ?? EMPTY_OPTIMISTIC_QUEUED : EMPTY_OPTIMISTIC_QUEUED
  )
  const cancelQueuedMessage = useAgentSessionStore((s) => s.cancelQueuedMessage)
  const sessions = useAgentSessionStore((s) => s.sessions)
  const runningSessionIds = useAgentSessionStore((s) => s.runningSessionIds)
  const currentSessionId = useAgentSessionStore((s) => s.currentSessionId)
  const currentCwd = useAgentSessionStore((s) => s.currentCwd)
  const pendingApprovals = useAgentSessionStore((s) => s.pendingApprovals)
  const setComposerInput = useAgentSessionStore((s) => s.setComposerInput)
  const newSession = useAgentSessionStore((s) => s.newSession)
  const resumeSession = useAgentSessionStore((s) => s.resumeSession)
  const deleteSession = useAgentSessionStore((s) => s.deleteSession)
  const renameSession = useAgentSessionStore((s) => s.renameSession)
  const setSessionPinned = useAgentSessionStore((s) => s.setSessionPinned)
  const initListeners = useAgentSessionStore((s) => s.initListeners)
  const fetchSessions = useAgentSessionStore((s) => s.fetchSessions)
  const rewindLastUserMessage = useAgentSessionStore((s) => s.rewindLastUserMessage)
  const forkSession = useAgentSessionStore((s) => s.forkSession)
  const copyText = useAgentSessionStore((s) => s.copyText)
  const foreignReview = useAgentSessionStore((s) => s.foreignReview)
  const setForeignReview = useAgentSessionStore((s) => s.setForeignReview)
  const fileChangesRecord = useAgentSessionStore((s) => s.fileChangesRecord)
  const forkOrigin = useAgentSessionStore((s) => s.forkOrigin)
  const setResumeAfterSwitchCwd = useAgentSessionStore((s) => s.setResumeAfterSwitchCwd)
  const consumeResumeAfterSwitchCwd = useAgentSessionStore((s) => s.consumeResumeAfterSwitchCwd)
  const agentApi = useAgentSessionApi()

  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null)
  const [renameTarget, setRenameTarget] = useState<{ id: string; title: string } | null>(null)
  /** 待确认的跨工作区会话：cwd 与当前工作区不一致时先弹窗再恢复。 */
  const [pendingForeignSession, setPendingForeignSession] = useState<{ id: string; cwd: string } | null>(null)
  const [cancellingQueuedKey, setCancellingQueuedKey] = useState<string | null>(null)
  const [rewindConfirmOpen, setRewindConfirmOpen] = useState(false)
  /** Analysis of the turn about to be abandoned, driving the rewind dialog's choices. */
  const [rewindAnalysis, setRewindAnalysis] = useState<AgentRewindAnalysis | null>(null)
  const [rewindError, setRewindError] = useState<string | null>(null)
  const [rewindBusy, setRewindBusy] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [forkMenuOpenFor, setForkMenuOpenFor] = useState<string | null>(null)
  const [isForking, setIsForking] = useState(false)
  const [forkToast, setForkToast] = useState<AgentForkToastState | null>(null)
  const isForkingRef = useRef(false)
  const forkToastTimerRef = useRef<number | null>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const historyMenuRef = useRef<AgentHistoryMenuHandle>(null)
  const autoFollowRef = useRef(true)
  const scrollRafRef = useRef<number | null>(null)

  const closeHistoryMenu = useCallback((): void => {
    historyMenuRef.current?.close()
  }, [])

  const clearForkToastTimer = useCallback((): void => {
    if (forkToastTimerRef.current !== null) {
      window.clearTimeout(forkToastTimerRef.current)
      forkToastTimerRef.current = null
    }
  }, [])

  const scheduleForkToastDismiss = useCallback((): void => {
    clearForkToastTimer()
    forkToastTimerRef.current = window.setTimeout(() => {
      forkToastTimerRef.current = null
      setForkToast(null)
    }, 4500)
  }, [clearForkToastTimer])

  const dismissForkToast = useCallback((): void => {
    clearForkToastTimer()
    setForkToast(null)
  }, [clearForkToastTimer])

  const handleConfirmFork = useCallback(async (): Promise<void> => {
    if (isForkingRef.current) return
    isForkingRef.current = true
    setIsForking(true)
    try {
      const ok = await forkSession()
      if (ok) {
        const nextState = agentApi.getState()
        if (nextState.currentSessionId) {
          setForkToast({
            sessionId: nextState.currentSessionId,
            parentSessionId: nextState.forkOrigin?.parentSessionId,
            parentSessionTitle: nextState.forkOrigin?.parentSessionTitle
          })
          scheduleForkToastDismiss()
        }
      }
    } finally {
      isForkingRef.current = false
      setIsForking(false)
    }
  }, [forkSession, scheduleForkToastDismiss, agentApi])

  const handleToggleForkMenu = useCallback((msgId: string): void => {
    setForkMenuOpenFor((cur) => (cur === msgId ? null : msgId))
  }, [])

  const handleCloseForkMenu = useCallback((): void => {
    setForkMenuOpenFor(null)
  }, [])

  const handleRewindClick = useCallback(async (): Promise<void> => {
    setRewindError(null)
    // Determine whether the turn about to be abandoned produced file changes.
    // The tracker indexes turns by user-message count, so the count here must
    // mirror it: number of user messages currently in the rendered timeline.
    const state = agentApi.getState()
    const userTurnCount = state.messages.filter((m) => m.role === 'user').length
    const record = state.fileChangesRecord
    const recordMatchesTurn =
      record !== null &&
      record.files.length > 0 &&
      (record.turnIndex === undefined ? true : record.turnIndex === userTurnCount)

    if (!recordMatchesTurn || !record || !state.currentSessionId) {
      setRewindAnalysis({ fileCount: 0, revertible: true, blockedReason: null, alreadyUndone: false })
      setRewindConfirmOpen(true)
      return
    }

    if (record.status === 'undone') {
      setRewindAnalysis({ fileCount: record.files.length, revertible: true, blockedReason: null, alreadyUndone: true })
      setRewindConfirmOpen(true)
      return
    }

    if (record.files.some((f) => f.noBaselineBlob)) {
      setRewindAnalysis({
        fileCount: record.files.length,
        revertible: false,
        blockedReason: '包含通过命令修改或超大文件，缺少修改前快照',
        alreadyUndone: false
      })
      setRewindConfirmOpen(true)
      return
    }

    // Files may have been externally modified since the turn ended — a stale
    // file makes a full revert unsafe, so the revert-all choice must be off.
    try {
      const staleRes = await window.api.agentCheckFilesStale(
        state.currentSessionId,
        record.files.map((f) => f.path),
        'target'
      )
      const staleCount = Object.values(staleRes?.data ?? {}).filter(Boolean).length
      if (staleCount > 0) {
        setRewindAnalysis({
          fileCount: record.files.length,
          revertible: false,
          blockedReason: `${staleCount} 个文件已被外部修改`,
          alreadyUndone: false
        })
      } else {
        setRewindAnalysis({ fileCount: record.files.length, revertible: true, blockedReason: null, alreadyUndone: false })
      }
    } catch {
      // Staleness check failed — stay conservative and offer no file revert.
      setRewindAnalysis({
        fileCount: record.files.length,
        revertible: false,
        blockedReason: '无法确认文件当前状态',
        alreadyUndone: false
      })
    }
    setRewindConfirmOpen(true)
  }, [agentApi])

  const handleRewindConfirm = useCallback(
    async (revertFiles: boolean): Promise<void> => {
      if (rewindBusy) return
      setRewindBusy(true)
      setRewindError(null)
      try {
        const result = await rewindLastUserMessage({ revertFiles })
        if (result.ok) {
          setRewindConfirmOpen(false)
        } else {
          // Keep the dialog open so the failure (and its reason) stays visible
          // and the user can pick the other option instead.
          setRewindError(result.error ?? '撤回失败')
        }
      } finally {
        setRewindBusy(false)
      }
    },
    [rewindBusy, rewindLastUserMessage]
  )

  const copyTimerRef = useRef<number | null>(null)
  const handleCancelQueued = useCallback(
    async (kind: 'steer' | 'followUp', index: number): Promise<void> => {
      const key = `${kind}:${index}`
      if (cancellingQueuedKey) return
      setCancellingQueuedKey(key)
      try {
        await cancelQueuedMessage(kind, index)
      } finally {
        setCancellingQueuedKey((cur) => (cur === key ? null : cur))
      }
    },
    [cancellingQueuedKey, cancelQueuedMessage]
  )
  const handleCopy = useCallback(
    (key: string, text: string): void => {
      void copyText(text).then((ok) => {
        if (!ok) return
        setCopiedId(key)
        if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = window.setTimeout(() => setCopiedId(null), 1500)
      })
    },
    [copyText]
  )

  useEffect(() => {
    const cleanup = initListeners()
    return () => cleanup()
  }, [initListeners])

  // 窗口可见态（最小化/被完全遮挡时为 hidden）：蓝点与已读回报的门槛。
  // 不用 document.hasFocus()——焦点被 webview/iframe 抢走时它为 false，
  // 会让正被看着的会话滞留未读。
  const [windowVisible, setWindowVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState === 'visible'
  )
  useEffect(() => {
    const sync = (): void => {
      setWindowVisible(document.visibilityState === 'visible')
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])

  // 面板在屏且窗口可见 = 用户此刻正看着这条会话；当前会话的未读不渲染蓝点。
  const isViewingCurrentSession = Boolean(currentSessionId) && isVisible && windowVisible

  // 未读「已看回报」：面板在屏且窗口可见 = 用户正看着这条会话，清除未读。
  // 门槛是可见而非聚焦（见上）；effect 依赖 unread 投影（sessions）而非一次性
  // 检查，覆盖四类路径：settle 时正看着 / 后台完成后最小化再恢复（visibilitychange
  // 事件）/ 切回该会话 / 面板由隐藏变可见（isVisible 翻转）。不绑定生命周期
  // 事件——任何时刻投影里出现未读且满足可见性即回报，时序天然幂等。
  const currentSessionUnread = useMemo(
    () => Boolean(currentSessionId && sessions.find((item) => item.id === currentSessionId)?.unread),
    [sessions, currentSessionId]
  )
  useEffect(() => {
    if (!currentSessionId || !currentSessionUnread) return
    if (!isVisible) return
    const reportIfViewing = (): void => {
      if (document.visibilityState === 'visible') {
        reportSessionViewed(currentSessionId)
      }
    }
    reportIfViewing()
    window.addEventListener('focus', reportIfViewing)
    document.addEventListener('visibilitychange', reportIfViewing)
    return () => {
      window.removeEventListener('focus', reportIfViewing)
      document.removeEventListener('visibilitychange', reportIfViewing)
    }
  }, [currentSessionId, currentSessionUnread, isVisible])

  // 历史入口图标的聚合未读：与弹窗行内蓝点同一数据源（含跨工作区会话），
  // 不单独维护第二套状态；运行中的会话尚未产生结局，不计入。
  // 正被看着的当前会话不计入——它从未离开视野，谈不上未读。
  const hasUnreadSessions = useMemo(
    () =>
      sessions.some(
        (item) =>
          item.unread &&
          !item.isRunning &&
          !(isViewingCurrentSession && item.id === currentSessionId)
      ),
    [sessions, isViewingCurrentSession, currentSessionId]
  )

  const hasConversationMessages = useMemo(
    () => messages.some((m) => m.role === 'user' || m.role === 'assistant'),
    [messages]
  )
  const [lightboxIndex, setLightboxIndex] = useState(-1)
  const conversationImages = useMemo(
    () => [
      ...messages.flatMap((m) => {
        if (m.role !== 'user') return []
        return m.content
          .filter((c) => c.type === 'image' && Boolean(c.data))
          .map((c, idx) => ({
            key: `${m.id}:${idx}`,
            src: c.data!,
            mimeType: c.mimeType || 'image/png'
          }))
      }),
      ...queuedSteering.flatMap((q, i) =>
        (q.images ?? []).map((img, idx) => ({
          key: `q-steer-${i}:${idx}`,
          src: img.dataUrl,
          mimeType: img.mimeType || 'image/png'
        }))
      ),
      ...queuedFollowUp.flatMap((q, i) =>
        (q.images ?? []).map((img, idx) => ({
          key: `q-followUp-${i}:${idx}`,
          src: img.dataUrl,
          mimeType: img.mimeType || 'image/png'
        }))
      ),
      ...optimisticQueued.flatMap((q) =>
        (q.images ?? []).map((img, idx) => ({
          key: `q-pending-${q.id}:${idx}`,
          src: img.dataUrl,
          mimeType: img.mimeType || 'image/png'
        }))
      )
    ],
    [messages, queuedSteering, queuedFollowUp, optimisticQueued]
  )
  const conversationLightboxItems = useMemo<LightboxImageItem[]>(
    () =>
      conversationImages.map((img) => ({
        nodeKey: img.key,
        src: img.src,
        altText: '',
        hideTitle: true
      })),
    [conversationImages]
  )
  const handlePreviewUserImage = useCallback(
    (messageId: string, imageIndex: number) => {
      const targetKey = `${messageId}:${imageIndex}`
      const idx = conversationImages.findIndex((img) => img.key === targetKey)
      if (idx >= 0) setLightboxIndex(idx)
    },
    [conversationImages]
  )
  const handleAttachLightboxImage = useCallback((item: LightboxImageItem) => {
    const mimeMatch = item.src.match(/^data:([^;]+);/i)
    const mimeType = mimeMatch?.[1] || 'image/png'
    agentApi.getState().addImageAttachment({
      dataUrl: item.src,
      mimeType,
      name: 'image'
    })
  }, [agentApi])
  const lastUserMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return messages[i].id
    }
    return null
  }, [messages])
  const hasPendingApproval = useMemo(
    () =>
      Boolean(currentSessionId) &&
      pendingApprovals.some(
        (r) =>
          r.sessionId === currentSessionId ||
          (r as unknown as { parentSessionId?: string }).parentSessionId === currentSessionId
      ),
    [pendingApprovals, currentSessionId]
  )
  // 严格按当前会话过滤：仅展示归属当前正在查看会话的审批卡，
  // 杜绝后台会话审批在新建空白草稿态（currentSessionId === null）或其他会话中串台弹出。
  const visibleApprovals = useMemo(
    () =>
      currentSessionId
        ? pendingApprovals.filter(
            (r) =>
              r.sessionId === currentSessionId ||
              // Worker 审批兼容形态：传输形保留 worker 子会话 id 时按 parentSessionId 归属呈现。
              (r as unknown as { parentSessionId?: string }).parentSessionId === currentSessionId
          )
        : [],
    [pendingApprovals, currentSessionId]
  )

  const globalPendingApprovals = useGlobalPendingApprovalsStore((s) => s.items)
  const pendingApprovalsBySession = useMemo(() => {
    const map = new Map<string, AgentApprovalRequest[]>()
    for (const req of globalPendingApprovals) {
      const sid = approvalSessionIdOf(req)
      const list = map.get(sid) ?? []
      list.push(req)
      map.set(sid, list)
    }
    return map
  }, [globalPendingApprovals])

  const sessionSummaryById = useMemo(() => {
    const map = new Map<string, (typeof sessions)[number]>()
    for (const s of sessions) map.set(s.id, s)
    return map
  }, [sessions])

  const backgroundApprovalGroups = useMemo<BackgroundApprovalGroup[]>(() => {
    const groups: BackgroundApprovalGroup[] = []
    for (const [sessionId, requests] of pendingApprovalsBySession.entries()) {
      if (sessionId === currentSessionId) continue
      const meta = sessionSummaryById.get(sessionId)
      const rawTitle = meta?.name || meta?.title || ''
      const sessionTitle = rawTitle && rawTitle !== '新会话' ? rawTitle : '后台对话'
      const cwd = meta?.cwd
      const isForeign = Boolean(cwd && workspacePath && normalizePath(cwd) !== normalizePath(workspacePath))
      const earliestAt = requests.reduce<number | undefined>((min, r) => {
        if (r.createdAt === undefined) return min
        return min === undefined ? r.createdAt : Math.min(min, r.createdAt)
      }, undefined)
      groups.push({
        sessionId,
        sessionTitle,
        cwd,
        folderName: isForeign && cwd ? baseName(cwd) : undefined,
        requests,
        earliestAt
      })
    }
    return groups.sort((a, b) => (a.earliestAt ?? 0) - (b.earliestAt ?? 0))
  }, [pendingApprovalsBySession, currentSessionId, sessionSummaryById, workspacePath])

  const backgroundApprovalSessionCount = backgroundApprovalGroups.length

  // 非阻塞后台运行会话数：排除当前查看中的会话，以及已卡在待确认审批的会话
  // （后者由琥珀色角标优先提示，避免阻塞态继续旋转误导为仍在自主推进）。
  const backgroundRunningSessionCount = useMemo(() => {
    const ids = new Set<string>()
    for (const id of runningSessionIds) ids.add(id)
    for (const item of sessions) {
      if (item.isRunning) ids.add(item.id)
    }
    let count = 0
    for (const id of ids) {
      if (id === currentSessionId) continue
      const pendingCount = Math.max(
        sessionSummaryById.get(id)?.pendingApprovalCount ?? 0,
        pendingApprovalsBySession.get(id)?.length ?? 0
      )
      if (pendingCount > 0) continue
      count += 1
    }
    return count
  }, [runningSessionIds, sessions, currentSessionId, sessionSummaryById, pendingApprovalsBySession])

  const queuedTotalCount = queuedSteering.length + queuedFollowUp.length + optimisticQueued.length
  const prevLastUserMsgIdRef = useRef<string | null>(lastUserMsgId)
  const prevQueuedCountRef = useRef<number>(queuedTotalCount)
  const prevSessionIdRef = useRef<string | null>(currentSessionId)

  const handleViewportScroll = useCallback((): void => {
    if (!isVisible) return
    const el = viewportRef.current
    if (!el) return
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    autoFollowRef.current = distanceToBottom <= 80
  }, [isVisible])

  // Smart auto-scroll: follow streaming via rAF only when near bottom,
  // and always jump to bottom when the user sends a message or switches session.
  useEffect(() => {
    if (currentSessionId !== prevSessionIdRef.current) {
      prevSessionIdRef.current = currentSessionId
      autoFollowRef.current = true
    }
    if (lastUserMsgId !== prevLastUserMsgIdRef.current) {
      prevLastUserMsgIdRef.current = lastUserMsgId
      if (lastUserMsgId !== null) {
        autoFollowRef.current = true
      }
    }
    if (queuedTotalCount !== prevQueuedCountRef.current) {
      const grew = queuedTotalCount > prevQueuedCountRef.current
      prevQueuedCountRef.current = queuedTotalCount
      if (grew) {
        autoFollowRef.current = true
      }
    }
    if (!isVisible || !autoFollowRef.current) return
    if (!viewportRef.current) return
    if (scrollRafRef.current !== null) return
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null
      const el = viewportRef.current
      if (el && autoFollowRef.current) {
        el.scrollTop = el.scrollHeight
      }
    })
  }, [messages, pendingApprovals, isVisible, currentSessionId, lastUserMsgId, queuedTotalCount])

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = null
      }
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
      clearForkToastTimer()
    }
  }, [clearForkToastTimer])

  useEffect(() => {
    setForkToast((prev) => (prev && prev.sessionId !== currentSessionId ? null : prev))
    setLightboxIndex(-1)
  }, [currentSessionId])

  // Sync workspacePath to AgentSession (only active/visible instance acts to avoid dual-sidebar double resets)
  const prevWorkspaceRef = useRef<string | null>(workspacePath)
  useEffect(() => {
    // 显式绑定实例（自由工作台面板）由面板宿主全权控制会话/工作区生命周期，
    // 不做「工作区变更 → 自动重置草稿」的 legacy 同步，避免多面板互相清空。
    if (workspaceExplicitlyBound) return
    if (!isVisible) return
    if (workspacePath && prevWorkspaceRef.current !== null && workspacePath !== prevWorkspaceRef.current) {
      if (consumeResumeAfterSwitchCwd(workspacePath)) {
        prevWorkspaceRef.current = workspacePath
        return
      }
      setForeignReview(false)
      void newSession(workspacePath)
    }
    prevWorkspaceRef.current = workspacePath
  }, [workspacePath, newSession, isVisible, consumeResumeAfterSwitchCwd, setForeignReview, workspaceExplicitlyBound])

  useEffect(() => {
    if (workspaceExplicitlyBound) return
    if (!isVisible) return
    // Only reset the draft when the bound workspace actually diverges; a null
    // session id is already the draft state and needs no further reset.
    // 失效工作区回看态下不重置：currentCwd 是失效路径，用户仍在浏览历史消息。
    // 回看态在 cwd 重新对齐工作区时自动退出（回看中新提问会在当前工作区开新会话）。
    if (foreignReview) {
      if (!currentCwd || !workspacePath || normalizePath(currentCwd) === normalizePath(workspacePath)) {
        setForeignReview(false)
      }
      return
    }
    if (workspacePath && currentCwd && normalizePath(currentCwd) !== normalizePath(workspacePath)) {
      void newSession(workspacePath)
    }
  }, [currentCwd, workspacePath, newSession, foreignReview, isVisible, setForeignReview, workspaceExplicitlyBound])

  const modelOptions = useMemo<DropdownOption<string>[]>(() => {
    const list: DropdownOption<string>[] = [
      {
        value: 'local-agent',
        label: 'Agent',
        description: '工作台知识与写作智能体'
      }
    ]
    const visibleModels = models.filter((m) => !m.hidden)
    for (const m of visibleModels) {
      list.push({
        value: m.id,
        label: m.name,
        logo: m.logo
      })
    }
    return list
  }, [models])

  const vaultName = useMemo(() => {
    if (!workspacePath) return ''
    const parts = workspacePath.replace(/[/\\]+$/, '').split(/[/\\]/)
    return parts[parts.length - 1] || workspacePath
  }, [workspacePath])

  const activeFileName = useMemo(() => {
    if (!activeFilePath) return ''
    const parts = activeFilePath.split(/[/\\]/)
    return parts[parts.length - 1] || activeFilePath
  }, [activeFilePath])

  const currentSessionTitle = useMemo(() => {
    if (!currentSessionId) return ''
    const title = sessions.find((s) => s.id === currentSessionId)?.title || ''
    return title === '新会话' ? '' : title
  }, [currentSessionId, sessions])

  const activeSessionSummary = useMemo(
    () => (currentSessionId ? sessions.find((s) => s.id === currentSessionId) : undefined),
    [currentSessionId, sessions]
  )

  const branchNumberById = useMemo(() => {
    const grouped = new Map<string, Array<{ id: string; createdAt: number }>>()
    for (const s of sessions) {
      if (!s.parentSessionId) continue
      const list = grouped.get(s.parentSessionId) ?? []
      list.push({ id: s.id, createdAt: s.createdAt })
      grouped.set(s.parentSessionId, list)
    }
    const map = new Map<string, number>()
    for (const list of grouped.values()) {
      list.sort((a, b) => a.createdAt - b.createdAt)
      list.forEach((item, idx) => map.set(item.id, idx + 1))
    }
    return map
  }, [sessions])

  const effectiveForkOrigin = useMemo(() => {
    if (forkOrigin) return forkOrigin
    if (activeSessionSummary?.parentSessionId || activeSessionSummary?.parentSessionTitle) {
      const parentExists = activeSessionSummary.parentSessionId
        ? sessions.some((s) => s.id === activeSessionSummary.parentSessionId)
        : false
      return {
        parentSessionId: activeSessionSummary.parentSessionId,
        parentSessionTitle: activeSessionSummary.parentSessionTitle,
        parentExists
      }
    }
    return null
  }, [forkOrigin, activeSessionSummary, sessions])

  const currentBranchNumber = currentSessionId ? branchNumberById.get(currentSessionId) : undefined
  const canJumpToParent = Boolean(
    effectiveForkOrigin?.parentSessionId && effectiveForkOrigin.parentExists !== false
  )
  const hasSessionContext = Boolean(currentSessionTitle || effectiveForkOrigin)

  const suggestions = useMemo(
    () => [
      {
        icon: 'pen_tool',
        label: '方案大纲起草',
        prompt: '请帮我起草一份结构严谨、逻辑清晰的方案大纲，包含核心目标、实施要点与具体步骤：'
      },
      {
        icon: 'auto_awesome',
        label: activeFileName ? '润色当前文档' : '文档深度润色',
        prompt: activeFilePath
          ? `请结合当前正在编辑的文档 @${activeFilePath}，帮我进行深度润色与结构优化，修正错别字与语病，提升专业度并保持行文连贯。`
          : '请帮我润色以下内容，修正语法与冗余表达，提升专业度并保持行文连贯：\n\n'
      },
      {
        icon: 'checklist',
        label: '提炼要点与待办',
        prompt: activeFilePath
          ? `请阅读当前文档 @${activeFilePath}，帮我提炼核心要点与关键结论，并整理出清晰的后续待办清单（Action Items）。`
          : '请帮我提炼长文材料的核心要点与关键结论，并整理出清晰的后续待办清单（Action Items）：\n\n'
      },
      {
        icon: 'auto_stories',
        label: '知识库脉络梳理',
        prompt: '请结合当前知识库中的笔记与文档，帮我梳理主要的主题内容与知识关联脉络。'
      }
    ],
    [activeFileName, activeFilePath]
  )

  const handleFillPrompt = useCallback(
    (promptText: string): void => {
      setComposerInput(promptText)
      setTimeout(() => {
        const textarea = viewportRef.current?.parentElement?.querySelector('textarea')
        if (textarea) {
          textarea.focus()
          const len = promptText.length
          textarea.setSelectionRange(len, len)
        }
      }, 0)
    },
    [setComposerInput]
  )

  const [approvalReturnOrigin, setApprovalReturnOrigin] = useState<AgentApprovalReturnOrigin | null>(null)

  const handleNewSession = useCallback((): void => {
    closeHistoryMenu()
    setApprovalReturnOrigin(null)
    void newSession(workspacePath || undefined)
  }, [closeHistoryMenu, newSession, workspacePath])

  const handleSelectSession = useCallback(
    (sessionId: string): void => {
      closeHistoryMenu()
      setApprovalReturnOrigin((prev) => (prev && prev.targetSessionId === sessionId ? prev : null))
      if (sessionId !== currentSessionId) {
        const session = sessions.find((s) => s.id === sessionId)
        const sessionCwd = session?.cwd
        // 显式绑定实例（自由工作台面板）：各面板工作区独立，跨区会话直接在本面板恢复，
        // 不牵动其他面板的工作区绑定；同区/跨区隔离由 editorContext 的 normalizePath 校验兜底。
        if (workspaceExplicitlyBound) {
          void resumeSession(sessionId)
          return
        }
        // legacy 侧边栏跨工作区会话：先弹窗确认；失效路径走只读回看；同工作区直接恢复。
        if (sessionCwd && normalizePath(sessionCwd) !== normalizePath(workspacePath)) {
          setPendingForeignSession({ id: sessionId, cwd: sessionCwd })
          return
        }
        void resumeSession(sessionId)
      }
    },
    [closeHistoryMenu, currentSessionId, resumeSession, sessions, workspacePath, workspaceExplicitlyBound]
  )

  const handleJumpToApprovalSession = useCallback(
    (targetSessionId: string): void => {
      const fromTitle = currentSessionId ? currentSessionTitle || '原对话' : '新建对话'
      const draftText = agentApi.getState().composerInput
      setApprovalReturnOrigin({
        targetSessionId,
        fromSessionId: currentSessionId,
        fromTitle,
        draftText
      })
      handleSelectSession(targetSessionId)
    },
    [agentApi, currentSessionId, currentSessionTitle, handleSelectSession]
  )

  const handleReturnFromApproval = useCallback(async (): Promise<void> => {
    const origin = approvalReturnOrigin
    setApprovalReturnOrigin(null)
    if (!origin) return
    if (origin.fromSessionId === null) {
      await newSession(workspacePath || undefined)
      if (origin.draftText) {
        setComposerInput(origin.draftText)
      }
      return
    }
    handleSelectSession(origin.fromSessionId)
  }, [approvalReturnOrigin, handleSelectSession, newSession, setComposerInput, workspacePath])

  const handleConfirmForeignSession = useCallback(async (): Promise<void> => {
    const pending = pendingForeignSession
    setPendingForeignSession(null)
    if (!pending) return
    // 标记"接下来发生的工作区切换是为了 resume 这条会话"，effect1 见标记跳过 draft 重置。
    setResumeAfterSwitchCwd(pending.cwd)
    const result = await setWorkspaceFolder(pending.cwd)
    if (result === 'switched') {
      setForeignReview(false)
      void resumeSession(pending.id)
      return
    }
    setResumeAfterSwitchCwd(null)
    // 用户取消（可视化编辑未保存选择留下）：不进回看，保持现状。
    if (result === 'cancelled') return
    // 目录失效（已删除/改名/盘符脱机）：setWorkspaceFolder 的 error 通道已提示；
    // 降级为只读回看——不切工作区直接恢复消息，标记豁免防 effect 清空。
    setForeignReview(true)
    void resumeSession(pending.id)
  }, [pendingForeignSession, resumeSession, setWorkspaceFolder, setResumeAfterSwitchCwd, setForeignReview])

  return (
    <div
      className="flex flex-col h-full bg-white dark:bg-gray-900 overflow-hidden"
      onDragOver={(e) => {
        // markdown 块拖拽放行（其余拖拽不干预，保持各子区域原有行为）。
        if (e.dataTransfer && Array.from(e.dataTransfer.types).includes(MC_MARKDOWN_BLOCK_MIME)) {
          e.preventDefault()
          try {
            e.dataTransfer.dropEffect = 'copy'
          } catch {
            // ignore
          }
        }
      }}
      onDrop={(e) => {
        // 落在 composer 之外的区域（会话流/空白区）：markdown 块追加到草稿末尾。
        // composer 内部的落点由 AgentComposer 自己的 drop 分支做 caret 精确插入，
        // 其 stopPropagation 保证不会走到这里。
        if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes(MC_MARKDOWN_BLOCK_MIME)) return
        const markdownText = e.dataTransfer.getData('text/plain')
        if (!markdownText) return
        e.preventDefault()
        const state = agentApi.getState()
        const before = state.composerInput
        state.setComposerInput(before ? `${before.replace(/\s+$/, '')}\n\n${markdownText}` : markdownText)
      }}
    >
      <div className="agent-header-container">
        <div
          {...(onHeaderPointerDown ? { 'data-pane-menu': true } : {})}
          onPointerDown={onHeaderPointerDown}
          onDoubleClick={
            onHeaderDoubleClick
              ? (e): void => {
                  const target = e.target as HTMLElement
                  if (target.closest('button, input, textarea, select, a, [data-no-pane-drag]')) return
                  onHeaderDoubleClick(e)
                }
              : undefined
          }
          className={`agent-card-header ${
            kbCompactHeader ? 'agent-card-header--compact' : 'agent-card-header--regular'
          } ${hasSessionContext ? 'agent-card-header--with-session' : ''} relative border-b border-gray-200/60 dark:border-white/10 bg-white dark:bg-gray-900 ${
            onHeaderPointerDown ? 'cursor-grab active:cursor-grabbing select-none' : ''
          }`}
        >
          <div className="agent-header-leading">
            {headerLeading}
            <div className="min-w-0">
              {hideModelSwitcher ? (
                <div className={`flex items-center gap-2 px-2 py-1 ${kbCompactHeader ? '' : '-ml-2'} pointer-events-none`}>
                  <img src={agentAvatar} alt="Agent" className="w-6 h-6 shrink-0" />
                  <h2 className="text-body-lg font-semibold text-text-primary">Agent</h2>
                </div>
              ) : (
                <CustomDropdown
                  value="local-agent"
                  disabled={isRunning}
                  onChange={(modelId): void => {
                    if (modelId !== 'local-agent') {
                      onModelChange?.(modelId)
                    }
                  }}
                  placeholder="Agent"
                  className="relative"
                  dropdownWidth="w-48"
                  buttonClassName={`flex items-center justify-between gap-2 rounded-lg px-2 py-1 ${kbCompactHeader ? '' : '-ml-2'} transition-colors ${isRunning ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-100 dark:hover:bg-gray-800'}`}
                  renderButton={(): JSX.Element => (
                    <div className="flex items-center gap-2">
                      <img src={agentAvatar} alt="Agent" className="w-6 h-6 shrink-0" />
                      <h2 className="text-body-lg font-semibold text-text-primary">Agent</h2>
                    </div>
                  )}
                  renderOption={(option, _isSelected, onSelect): JSX.Element => {
                    const model = models.find((m) => m.id === option.value)
                    const hasDeepResearch = model && DEEP_RESEARCH_SUPPORTED_MODEL_IDS.has(model.id)
                    const hasImageGen = model && IMAGE_GENERATION_SUPPORTED_MODEL_IDS.has(model.id)
                    const isLocalAgent = option.value === 'local-agent'
                    return (
                      <button
                        type="button"
                        onClick={onSelect}
                        className="w-full flex items-center justify-between gap-3 px-3 py-2 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors text-left"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {option.logo ? (
                            <img
                              alt={model?.name || option.label}
                              className="w-5 h-5 shrink-0"
                              src={model?.logo || option.logo}
                            />
                          ) : isLocalAgent ? (
                            <img src={agentAvatar} alt="Agent" className="w-5 h-5 shrink-0" />
                          ) : null}
                          <span className="text-text-primary text-body truncate">{option.label}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {hasDeepResearch && (
                            <AppIcon name="biotech" size={16} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors" title="深度研究" />
                          )}
                          {hasImageGen && (
                            <AppIcon name="image" size={16} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors" title="AI 生图" />
                          )}
                        </div>
                      </button>
                    )
                  }}
                  options={modelOptions}
                />
              )}
            </div>
          </div>

          {hasSessionContext && (
            <div className="agent-session-slot">
              {effectiveForkOrigin && (
                <button
                  type="button"
                  disabled={!canJumpToParent}
                  onClick={() => {
                    if (effectiveForkOrigin.parentSessionId && canJumpToParent) {
                      handleSelectSession(effectiveForkOrigin.parentSessionId)
                    }
                  }}
                  className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-blue-50 dark:bg-primary-fill/20 text-primary dark:text-blue-300 text-tiny font-semibold border border-blue-200/70 dark:border-primary/30 transition-colors ${
                    canJumpToParent
                      ? 'hover:bg-blue-100 dark:hover:bg-primary-fill/30 cursor-pointer'
                      : 'cursor-default opacity-80'
                  }`}
                  title={
                    canJumpToParent
                      ? `分支自「${effectiveForkOrigin.parentSessionTitle || '原对话'}」· 点击返回原对话`
                      : `分支自「${effectiveForkOrigin.parentSessionTitle || '原对话'}」(原对话已删除)`
                  }
                >
                  <AppIcon name="git_branch" size={12} />
                  <span>{currentBranchNumber ? `分支 #${currentBranchNumber}` : '分支'}</span>
                </button>
              )}
              {currentSessionTitle && (
                <button
                  type="button"
                  onClick={() => {
                    if (currentSessionId) {
                      setRenameTarget({ id: currentSessionId, title: currentSessionTitle })
                    }
                  }}
                  className="group/title min-w-0 max-w-full inline-flex items-center justify-center gap-1 rounded px-1 py-0.5 text-label text-text-secondary transition-colors hover:bg-black/5 dark:hover:bg-white/10 hover:text-text-primary"
                  title={`修改标题：${currentSessionTitle}`}
                  aria-label={`修改标题：${currentSessionTitle}`}
                  {...(onHeaderPointerDown || onHeaderDoubleClick
                    ? { 'data-no-pane-drag': true }
                    : {})}
                >
                  <span className="truncate" title={currentSessionTitle}>{currentSessionTitle}</span>
                  <AppIcon
                    name="edit"
                    size={12}
                    className="shrink-0 text-text-secondary opacity-0 transition-opacity group-hover/title:opacity-100 group-focus-visible/title:opacity-100"
                  />
                </button>
              )}
            </div>
          )}

          <div className="agent-header-actions">
            <button
              type="button"
              onClick={handleNewSession}
              className="w-7 h-7 rounded-full flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10 transition-all duration-200"
              title="新建会话"
              aria-label="新建会话"
            >
              <AppIcon name="new_session" size={20} />
            </button>

            <AgentHistoryMenu
              ref={historyMenuRef}
              sessions={sessions}
              currentSessionId={currentSessionId}
              workspacePath={workspacePath}
              isViewingCurrentSession={isViewingCurrentSession}
              pendingApprovalsBySession={pendingApprovalsBySession}
              branchNumberById={branchNumberById}
              backgroundApprovalSessionCount={backgroundApprovalSessionCount}
              backgroundRunningSessionCount={backgroundRunningSessionCount}
              hasUnreadSessions={hasUnreadSessions}
              fetchSessions={fetchSessions}
              setSessionPinned={setSessionPinned}
              copyText={copyText}
              onNewSession={handleNewSession}
              onSelectSession={handleSelectSession}
              onJumpToApprovalSession={handleJumpToApprovalSession}
              setRenameTarget={setRenameTarget}
              setDeleteTarget={setDeleteTarget}
            />

            {headerActions}
          </div>
        </div>
      </div>

        <div className="flex-1 flex flex-col min-h-0 relative">
          <AgentRunControls
            forkToast={forkToast}
            currentSessionId={currentSessionId}
            approvalReturnOrigin={approvalReturnOrigin}
            clearForkToastTimer={clearForkToastTimer}
            scheduleForkToastDismiss={scheduleForkToastDismiss}
            dismissForkToast={dismissForkToast}
            handleSelectSession={handleSelectSession}
            handleReturnFromApproval={handleReturnFromApproval}
            setApprovalReturnOrigin={setApprovalReturnOrigin}
            rewindConfirmOpen={rewindConfirmOpen}
            setRewindConfirmOpen={setRewindConfirmOpen}
            rewindAnalysis={rewindAnalysis}
            rewindError={rewindError}
            rewindBusy={rewindBusy}
            handleRewindConfirm={handleRewindConfirm}
          />

          {/* 失效工作区回看提示：cwd 已失效的会话恢复后，新消息会在当前工作区开新会话 */}
          {foreignReview && (
            <div className="px-5 pt-2 shrink-0">
              <div className="text-caption text-text-secondary bg-gray-50 border border-gray-200/60 rounded-lg px-3 py-1.5 dark:bg-white/5 dark:border-white/10">
                回看已失效工作区的对话 · 新消息将在当前工作区开始新对话
              </div>
            </div>
          )}
          <div className="flex-1 flex flex-col min-h-0 relative">
            <div
              ref={viewportRef}
              onScroll={handleViewportScroll}
              className="flex-1 overflow-y-auto overflow-x-hidden px-5 py-3 space-y-3"
            >
            <AgentTranscript
              messages={messages}
              isRunning={isRunning}
              isCompacting={isCompacting}
              currentCwd={currentCwd}
              currentSessionId={currentSessionId}
              hasPendingApproval={hasPendingApproval}
              visibleApprovals={visibleApprovals}
              queuedSteering={queuedSteering}
              queuedFollowUp={queuedFollowUp}
              optimisticQueued={optimisticQueued}
              cancellingQueuedKey={cancellingQueuedKey}
              fileChangesRecord={fileChangesRecord}
              copiedId={copiedId}
              forkMenuOpenFor={forkMenuOpenFor}
              isForking={isForking}
              effectiveForkOrigin={effectiveForkOrigin}
              canJumpToParent={canJumpToParent}
              handleSelectSession={handleSelectSession}
              handleCopy={handleCopy}
              handleRewindClick={handleRewindClick}
              handlePreviewUserImage={handlePreviewUserImage}
              handleCancelQueued={handleCancelQueued}
              handleToggleForkMenu={handleToggleForkMenu}
              handleCloseForkMenu={handleCloseForkMenu}
              handleConfirmFork={handleConfirmFork}
            />
            </div>

            {/* 回复正文划词胶囊：选中即现的顶部悬浮条（添加到对话 / 在侧边栏提问） */}
            <AgentReplySelectionCapsule viewportRef={viewportRef} />

            {/* 空态欢迎区脱离 flex-1 高度流，避免底部输入框粘贴图片或换行增高时挤压居中偏移 */}
            {!hasConversationMessages && visibleApprovals.length === 0 && queuedTotalCount === 0 && (
              <div className="absolute inset-x-0 top-0 bottom-[124px] overflow-y-auto overflow-x-hidden px-5 py-3">
                <div className="min-h-full flex flex-col items-center justify-center text-center p-6 select-none">
                  <div className="relative mb-4 flex items-center justify-center">
                    <img src={agentAvatar} alt="Agent" className="w-12 h-12 avatar-breathing select-none" />
                  </div>

                  <h3 className="font-semibold text-text-primary text-title tracking-tight mb-2">
                    今天想梳理或写点什么？
                  </h3>

                  {workspacePath ? (
                    <div
                      className="inline-flex items-center gap-1.5 text-caption text-text-secondary bg-gray-100 dark:bg-gray-800 hover:bg-gray-200/80 dark:hover:bg-gray-700 px-3 py-1 rounded-full border border-gray-200/60 dark:border-white/10 transition-colors mb-6 cursor-default"
                      title={workspacePath}
                    >
                      <AppIcon name="folder_open" size={14} className="text-primary/80 shrink-0" />
                      <span className="font-medium text-text-primary truncate max-w-[200px]">
                        {vaultName}
                      </span>
                    </div>
                  ) : (
                    <p className="text-body text-text-secondary mb-6">
                      在左侧工作台打开文件夹以启用知识库
                    </p>
                  )}

                  <div className="grid grid-cols-2 gap-2.5 w-full max-w-sm">
                    {suggestions.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        disabled={!workspacePath}
                        onClick={() => handleFillPrompt(item.prompt)}
                        className="group flex flex-col items-start p-3.5 rounded-xl border border-gray-200/80 dark:border-white/10 bg-white dark:bg-gray-800/80 hover:border-primary/40 hover:shadow-sm hover:-translate-y-0.5 transition-all text-left disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        <div className="flex items-center justify-between w-full mb-2.5">
                          <div className="w-7 h-7 rounded-lg bg-gray-50 dark:bg-gray-700/60 border border-gray-200/60 dark:border-white/10 flex items-center justify-center text-text-secondary group-hover:text-primary group-hover:bg-blue-50/80 dark:group-hover:bg-primary-fill/15 transition-colors shadow-sm">
                            <AppIcon name={item.icon} size={16} />
                          </div>
                          <AppIcon name="arrow_outward" size={14} className="text-gray-300 dark:text-gray-600 opacity-0 group-hover:opacity-100 group-hover:text-primary transition-all -translate-x-0.5 group-hover:translate-x-0" />
                        </div>
                        <span className="text-body font-medium text-text-primary group-hover:text-primary transition-colors leading-snug">
                          {item.label}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* 后台对话待确认提示（非侵入式流内条）+ Worker 覆盖层 + 输入框 */}
            <AgentOverlayHost
              backgroundApprovalGroups={backgroundApprovalGroups}
              onGoToSession={handleJumpToApprovalSession}
              deleteTarget={deleteTarget}
              renameTarget={renameTarget}
              pendingForeignSession={pendingForeignSession}
              deleteSession={deleteSession}
              renameSession={renameSession}
              setDeleteTarget={setDeleteTarget}
              setRenameTarget={setRenameTarget}
              handleConfirmForeignSession={handleConfirmForeignSession}
              setPendingForeignSession={setPendingForeignSession}
              lightboxIndex={lightboxIndex}
              conversationLightboxItems={conversationLightboxItems}
              setLightboxIndex={setLightboxIndex}
              handleAttachLightboxImage={handleAttachLightboxImage}
            />
            <AgentComposer />
          </div>
        </div>

      </div>
  )
}

export default memo(AgentCard)
