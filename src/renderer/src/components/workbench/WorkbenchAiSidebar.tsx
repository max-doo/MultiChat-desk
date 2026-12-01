import { memo, useRef, useEffect, useState, useMemo, useCallback } from 'react'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import { useAppStore } from '../../store/appStore'
import { useWorkbenchStore, type KbSlotId } from '../../store/workbenchStore'
import WebviewCard, { type WebviewCardRef } from '../WebviewCard'
import { assistantReplyConfigs } from '../../../../shared/config/selectors'
import {
  generateInsertReplyButtonScript,
  generateGeminiCanvasSaveButtonScript,
  generateWorkbenchLifecycleStateScript,
  generateFileUploadStateScript,
  type FileUploadData
} from '../../../../shared/utils/webviewScripts'
import { defaultSelectors } from '../../../../shared/config/selectors'
import { AppIcon } from '../icons/AppIcon'
import { extractLocalPath, collectLocalPaths } from './WorkbenchFileTree'
import {
  WORKBENCH_SEND_FILE_EVENT,
  WORKBENCH_SEND_IMAGE_EVENT,
  WORKBENCH_UPLOAD_NODES_EVENT,
  WORKBENCH_ASK_WEBVIEW_EVENT,
  registerSidebarWcId,
  unregisterSidebarWcId,
  type WorkbenchSendFileDetail,
  type WorkbenchSendImageDetail,
  type WorkbenchUploadNodesDetail,
  type WorkbenchAskWebviewDetail
} from './workbenchAiEvents'
import { getFileCategory, type WorkbenchFileNode } from '../../../../shared/types/workbench'
import { dedupeByKey } from './agent/filePathUtils'
import { useMarkdownBlockDrag, peekMarkdownBlockDrag } from './markdown/blockDragState'
import {
  dataUrlToBlob,
  getImageExtFromMime,
  rasterizeBlobToPngBlob
} from '../../utils/imageClipboard'

const SUPPORTED_IMAGE_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
])

const INSERT_PREFIX = '__MC_INSERT_CURRENT__'
const SAVE_PREFIX = '__MC_SAVE_NEW__'
const CANVAS_SAVE_PREFIX = '__MC_GEMINI_CANVAS_SAVE__'

const canvasSaveTurndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-'
})
canvasSaveTurndown.use(gfm)

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.csv': 'text/csv',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
  '.tar': 'application/x-tar',
  '.gz': 'application/gzip',
  '.7z': 'application/x-7z-compressed',
  '.js': 'text/javascript',
  '.ts': 'text/typescript',
  '.py': 'text/x-python',
  '.java': 'text/x-java-source',
  '.c': 'text/x-c',
  '.cpp': 'text/x-c++',
  '.html': 'text/html',
  '.css': 'text/css',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.xml': 'application/xml',
  '.sh': 'application/x-sh',
  '.bash': 'application/x-sh',
  '.sql': 'application/sql',
  '.rs': 'text/x-rust',
  '.go': 'text/x-go',
  '.toml': 'application/toml',
  '.ini': 'text/plain',
  '.env': 'text/plain',
  '.log': 'text/plain',
  '.ps1': 'text/plain'
}

function getMimeType(fileNameOrExt: string): string {
  const lastDot = fileNameOrExt.lastIndexOf('.')
  const ext = (lastDot !== -1 ? fileNameOrExt.slice(lastDot) : fileNameOrExt).toLowerCase()
  const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`
  if (MIME_BY_EXT[normalizedExt]) {
    return MIME_BY_EXT[normalizedExt]
  }
  const category = getFileCategory(fileNameOrExt)
  if (category === 'code' || category === 'text' || category === 'markdown') {
    return 'text/plain'
  }
  return 'application/octet-stream'
}

function resolveAbsoluteFilePath(filePath: string, workspacePath?: string | null): string {
  if (!filePath) return ''
  const isAbs = /^[a-zA-Z]:[/\\]/.test(filePath) || filePath.startsWith('/') || filePath.startsWith('\\\\')
  if (isAbs) return filePath
  if (workspacePath) {
    const cleanRoot = workspacePath.replace(/[/\\]+$/, '')
    const cleanRel = filePath.replace(/^[/\\]+/, '')
    const sep = cleanRoot.includes('\\') ? '\\' : '/'
    return `${cleanRoot}${sep}${cleanRel.replace(/\//g, sep)}`
  }
  return filePath
}

/** 等侧边栏完成一帧布局后再操作 Webview，避免折叠态下 guest 仍为 0 尺寸。 */
function runAfterPanePaint(fn: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(fn))
}

type UploadNode = Pick<WorkbenchFileNode, 'path' | 'name' | 'isDirectory' | 'size' | 'extension'> & {
  fullPath?: string
}

function mapNodesToUploads(nodes: UploadNode[]): {
  files: FileUploadData[]
  skippedFolders: string[]
} {
  const workspacePath = useWorkbenchStore.getState().workspacePath
  const skippedFolders = nodes.filter((node) => node.isDirectory).map((node) => node.name)
  const files = nodes
    .filter((node) => !node.isDirectory && Boolean(node.fullPath || node.path))
    .map((node) => ({
      filePath: resolveAbsoluteFilePath(node.fullPath || node.path, workspacePath),
      fileName: node.name,
      mimeType: getMimeType(node.extension || node.name),
      size: node.size || 0
    }))
  return { files, skippedFolders }
}

const TOAST_MESSAGE_MAX_CHARS = 64
/** 上传锁超过该时长仍未释放，视为已僵死，允许新一批上传接管。 */
const UPLOAD_LOCK_STALE_MS = 3 * 60_000
/** 工作台离开前台后的交互宽限；到点仍忙时会重新排期。 */
const SIDEBAR_HIBERNATE_GRACE_MS = 30_000
/** 侧栏折叠后保持挂载的宽限期，短时反复开关不重载网页。 */
const SIDEBAR_COLLAPSE_GRACE_MS = 45_000
/** 页面持续处于未就绪（加载失败/未登录态等）时允许休眠的宽限期。 */
const SIDEBAR_NOT_READY_GRACE_MS = 60_000
/** 休眠超过该阈值且仍处于后台的非当前平台，完全卸载 WebviewCard 回收 guest 进程。 */
const SIDEBAR_UNMOUNT_IDLE_MS = 10 * 60_000
/** 休眠恢复后等待页面和输入框重新就绪，避免紧接着的上传/注入落在加载中的页面。 */
const SIDEBAR_RESUME_READY_TIMEOUT_MS = 30_000

type SidebarLifecyclePhase = 'live' | 'scheduled' | 'suspending' | 'suspended' | 'resuming'

interface SidebarLifecycleEntry {
  phase: SidebarLifecyclePhase
  timer: ReturnType<typeof setTimeout> | null
  unmountTimer: ReturnType<typeof setTimeout> | null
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

/** 提示条只展示结论，超长错误详情放进控制台，避免撑满侧边栏。 */
function truncateToastMessage(message: string): string {
  const normalized = message.replace(/\s+/g, ' ').trim()
  return normalized.length > TOAST_MESSAGE_MAX_CHARS
    ? `${normalized.slice(0, TOAST_MESSAGE_MAX_CHARS - 1)}…`
    : normalized
}

interface ReplyPayload {
  platformId: string
  replyMd: string
  replyHash: string
  conversationUrl: string
  title: string
}

interface CanvasSavePayload {
  x: number
  y: number
  title: string
}

/** 给一个 workbench 侧边栏 webview 注入按钮脚本 + 挂载 console-message 监听。 */
function attachWorkbenchReplyButtons(
  webview: Electron.WebviewTag,
  modelId: string,
  onInsert: (p: ReplyPayload) => void,
  onSave: (p: ReplyPayload) => void,
  onCanvasSave?: (p: CanvasSavePayload) => void
): () => void {
  const cfg = assistantReplyConfigs[modelId] || {}
  const inject = (): void => {
    try {
      const modelSel = defaultSelectors.models[modelId]
      void webview.executeJavaScript(
        generateInsertReplyButtonScript(
          modelId,
          cfg,
          modelSel || ({ messageContainer: [] } as never)
        )
      ).catch(() => undefined)
      if (modelId === 'gemini') {
        void webview.executeJavaScript(generateGeminiCanvasSaveButtonScript()).catch(() => undefined)
      }
    } catch { /* webview 可能已导航 */ }
  }
  const onConsole = (e: Electron.ConsoleMessageEvent): void => {
    const msg = e.message || ''
    if (msg.startsWith(CANVAS_SAVE_PREFIX)) {
      try {
        const payload = JSON.parse(msg.slice(CANVAS_SAVE_PREFIX.length)) as CanvasSavePayload
        onCanvasSave?.(payload)
      } catch { /* 解析失败忽略 */ }
      return
    }
    const isInsert = msg.startsWith(INSERT_PREFIX)
    const isSave = msg.startsWith(SAVE_PREFIX)
    if (!isInsert && !isSave) return
    try {
      const payload = JSON.parse(msg.slice(isInsert ? INSERT_PREFIX.length : SAVE_PREFIX.length)) as ReplyPayload
      if (isInsert) onInsert(payload)
      else onSave(payload)
    } catch { /* 解析失败忽略 */ }
  }
  webview.addEventListener('dom-ready', inject)
  webview.addEventListener('did-navigate-in-page', inject)
  webview.addEventListener('console-message', onConsole)
  inject()
  return () => {
    webview.removeEventListener('dom-ready', inject)
    webview.removeEventListener('did-navigate-in-page', inject)
    webview.removeEventListener('console-message', onConsole)
  }
}

interface WorkbenchAiSidebarProps {
  isActive?: boolean
  /** 所在槽位 id：模型记忆、事件路由目标、webviewInstanceId 命名全部按槽位归属 */
  slotId?: KbSlotId
  /** 槽位 chrome 注入：类型徽章（头部最左侧） */
  headerLeading?: React.ReactNode
  /** 槽位 chrome 注入：分栏/关闭按钮（头部右侧操作位） */
  headerActions?: React.ReactNode
}

function WorkbenchAiSidebar({ isActive = true, slotId = 'slot1', headerLeading, headerActions }: WorkbenchAiSidebarProps): JSX.Element | null {
  const models = useAppStore((s) => s.models)
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const slotType = useWorkbenchStore((s) => s.sidebarSlots.find((slot) => slot.id === slotId)?.type)
  const slotModelId = useWorkbenchStore((s) => s.slotAiModel[slotId])
  const setSlotAiModel = useWorkbenchStore((s) => s.setSlotAiModel)
  const draggingNodes = useWorkbenchStore((s) => s.draggingNodes)
  const setDraggingNodes = useWorkbenchStore((s) => s.setDraggingNodes)
  const markdownBlockDrag = useMarkdownBlockDrag()
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const isDirty = useWorkbenchStore((s) => s.isDirty)
  const saveActiveFile = useWorkbenchStore((s) => s.saveActiveFile)
  const visible = sidebarOpen && slotType === 'ai'
  // 侧边栏为隔离场景（isolated），切换目标与下拉选项一致使用全量模型；
  // 若按主界面阵容的 enabled 过滤，选中未启用模型时无法挂载对应 webview，导致"切换不了"
  const availableModels = models

  const currentModel = useMemo(() => {
    return (
      availableModels.find((m) => m.id === slotModelId) ||
      availableModels[0] ||
      models[0]
    )
  }, [availableModels, models, slotModelId])

  // 已挂载的模型集合，保证切换平台不丢失已有页面状态
  const [mountedSidebarModels, setMountedSidebarModels] = useState<Set<string>>(() => {
    return new Set(currentModel ? [currentModel.id] : [])
  })
  // 侧栏主体是否挂载：折叠后先保留宽限期，超时再卸载以防短时切换反复重载。
  const [shouldMountBody, setShouldMountBody] = useState<boolean>(() => visible)

  // 保证 currentModel 始终加入 mountedSidebarModels
  useEffect(() => {
    if (currentModel?.id) {
      setMountedSidebarModels((prev) => {
        if (prev.has(currentModel.id)) return prev
        const next = new Set(prev)
        next.add(currentModel.id)
        return next
      })
    }
  }, [currentModel?.id])

  const sidebarRefs = useRef<Map<string, WebviewCardRef>>(new Map())
  const registeredWcIdsRef = useRef<Map<string, number>>(new Map())
  const lifecycleEntriesRef = useRef<Map<string, SidebarLifecycleEntry>>(new Map())
  const preservedStateRef = useRef<Map<string, { url?: string; draft?: string }>>(new Map())
  const notReadySinceRef = useRef<Map<string, number>>(new Map())
  const collapseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedSidebarModelsRef = useRef(mountedSidebarModels)
  const activityCountsRef = useRef<Map<string, number>>(new Map())
  const isActiveRef = useRef(isActive)
  const visibleRef = useRef(visible)
  const windowVisibleRef = useRef(true)
  const currentModelIdRef = useRef(currentModel?.id ?? null)
  const conversationPlatformRef = useRef<string | null>(null)
  const disposedRef = useRef(false)

  mountedSidebarModelsRef.current = mountedSidebarModels
  isActiveRef.current = isActive
  visibleRef.current = visible
  currentModelIdRef.current = currentModel?.id ?? null

  // 待定位的会话；卡片可能尚未挂载/仍在加载，交给下方轮询落实导航。
  const [conversationTarget, setConversationTarget] = useState<{
    platformId: string
    url: string
  } | null>(null)
  const insertReplyIntoActiveMarkdown = useWorkbenchStore((s) => s.insertReplyIntoActiveMarkdown)
  const saveReplyAsNewMarkdown = useWorkbenchStore((s) => s.saveReplyAsNewMarkdown)
  const pendingConversationOpen = useWorkbenchStore((s) => s.pendingConversationOpen)
  const consumeConversationOpen = useWorkbenchStore((s) => s.consumeConversationOpen)

  // 防双击：同一条回复在短时间窗内只插入一次（撤回/采纳后重试已超过窗口，允许）
  const lastInsertRef = useRef<Map<string, { hash: string; at: number }>>(new Map())

  const [isExternalFileDragging, setIsExternalFileDragging] = useState(false)
  const [toast, setToast] = useState<{
    type: 'info' | 'success' | 'error'
    message: string
  } | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const uploadingRef = useRef<{ id: number; startedAt: number } | null>(null)
  const uploadGenerationRef = useRef(0)
  const [isUploading, setIsUploading] = useState(false)

  const showToast = useCallback(
    (type: 'info' | 'success' | 'error', message: string, autoHideMs = 4000) => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current)
        toastTimerRef.current = null
      }
      setToast({ type, message: truncateToastMessage(message) })
      if (autoHideMs > 0) {
        toastTimerRef.current = setTimeout(() => {
          setToast(null)
          toastTimerRef.current = null
        }, autoHideMs)
      }
    },
    []
  )

  const getLifecycleEntry = useCallback((modelId: string): SidebarLifecycleEntry => {
    const existing = lifecycleEntriesRef.current.get(modelId)
    if (existing) return existing
    const entry: SidebarLifecycleEntry = {
      phase: 'live',
      timer: null,
      unmountTimer: null,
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
      if (entry.unmountTimer) {
        clearTimeout(entry.unmountTimer)
        entry.unmountTimer = null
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

  const scheduleSuspendedUnmount = useCallback(
    (modelId: string): void => {
      if (disposedRef.current) return
      const entry = getLifecycleEntry(modelId)
      if (entry.unmountTimer) clearTimeout(entry.unmountTimer)
      entry.unmountTimer = setTimeout(() => {
        entry.unmountTimer = null
        if (
          disposedRef.current ||
          entry.desiredLive ||
          entry.phase !== 'suspended' ||
          isSidebarSurfaceActive(modelId) ||
          currentModelIdRef.current === modelId
        ) {
          return
        }
        if (entry.timer) {
          clearTimeout(entry.timer)
          entry.timer = null
        }
        lifecycleEntriesRef.current.delete(modelId)
        notReadySinceRef.current.delete(modelId)
        console.log(`[workbench-lifecycle] unmount idle ${modelId}`)
        setMountedSidebarModels((prev) => {
          if (!prev.has(modelId)) return prev
          const next = new Set(prev)
          next.delete(modelId)
          return next
        })
      }, SIDEBAR_UNMOUNT_IDLE_MS)
    },
    [getLifecycleEntry, isSidebarSurfaceActive]
  )

  const scheduleSidebarSuspend = useCallback(
    (modelId: string): void => {
      if (disposedRef.current) return
      const entry = getLifecycleEntry(modelId)
      entry.desiredLive = false
      if (entry.timer) clearTimeout(entry.timer)
      entry.timer = null
      if (entry.phase === 'suspended') {
        if (currentModelIdRef.current !== modelId && !entry.unmountTimer) {
          scheduleSuspendedUnmount(modelId)
        }
        return
      }
      if (entry.phase !== 'suspending' && entry.phase !== 'resuming') entry.phase = 'scheduled'
      entry.timer = setTimeout(() => {
        entry.timer = null
        void attemptSidebarSuspendRef.current(modelId)
      }, SIDEBAR_HIBERNATE_GRACE_MS)
    },
    [getLifecycleEntry, scheduleSuspendedUnmount]
  )

  const isSidebarPageBusy = useCallback(async (modelId: string): Promise<boolean> => {
    if ((activityCountsRef.current.get(modelId) || 0) > 0) return true
    if (uploadingRef.current || conversationPlatformRef.current === modelId) return true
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
  }, [])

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
        if (currentModelIdRef.current !== modelId) {
          scheduleSuspendedUnmount(modelId)
        }
      } else if (entry.phase === 'live') {
        scheduleSidebarSuspend(modelId)
      }
    },
    [
      ensureSidebarLive,
      getLifecycleEntry,
      isSidebarPageBusy,
      isSidebarSurfaceActive,
      scheduleSidebarSuspend,
      scheduleSuspendedUnmount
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

  // 保活边界（redesign）：类型切走 ≠ 卸载——React 子树始终保活，
  // 非当前平台经 hibernate 控成本（reconcile 按 visible 判定，含类型维度）；
  // 只有侧边栏整体关闭才走「宽限期后卸载主体」的资源回收路径。
  useEffect(() => {
    if (sidebarOpen) {
      if (collapseTimerRef.current) {
        clearTimeout(collapseTimerRef.current)
        collapseTimerRef.current = null
      }
      setShouldMountBody(true)
      return
    }
    if (!shouldMountBody) return

    const scheduleCollapseCleanup = (): void => {
      if (collapseTimerRef.current) clearTimeout(collapseTimerRef.current)
      collapseTimerRef.current = setTimeout(() => {
        collapseTimerRef.current = null
        void (async () => {
          if (disposedRef.current || useWorkbenchStore.getState().sidebarOpen) return
          const activeId = currentModelIdRef.current
          if (activeId && mountedSidebarModelsRef.current.has(activeId)) {
            if (await isSidebarPageBusy(activeId)) {
              if (!disposedRef.current && !useWorkbenchStore.getState().sidebarOpen) {
                scheduleCollapseCleanup()
              }
              return
            }
          }
          if (disposedRef.current || useWorkbenchStore.getState().sidebarOpen) return

          // 卸载前为未休眠的当前/后台平台保存 URL 与输入草稿
          for (const modelId of mountedSidebarModelsRef.current) {
            const ref = sidebarRefs.current.get(modelId)
            if (ref && !ref.isHibernated()) {
              try {
                const res = await ref.suspend()
                if (res.success) {
                  preservedStateRef.current.set(modelId, {
                    url: res.savedUrl,
                    draft: res.savedDraft
                  })
                }
              } catch {
                // ignore
              }
            }
          }
          if (disposedRef.current || useWorkbenchStore.getState().sidebarOpen) return

          for (const entry of lifecycleEntriesRef.current.values()) {
            if (entry.timer) clearTimeout(entry.timer)
            if (entry.unmountTimer) clearTimeout(entry.unmountTimer)
            entry.timer = null
            entry.unmountTimer = null
          }
          lifecycleEntriesRef.current.clear()
          notReadySinceRef.current.clear()

          // 收缩为仅保留当前选中模型，展开时不再并发重载全部历史平台
          setMountedSidebarModels((prev) => {
            const cur = currentModelIdRef.current
            if (cur) {
              if (prev.size === 1 && prev.has(cur)) return prev
              return new Set([cur])
            }
            return prev.size === 0 ? prev : new Set()
          })
          setShouldMountBody(false)
        })()
      }, SIDEBAR_COLLAPSE_GRACE_MS)
    }

    scheduleCollapseCleanup()
    return () => {
      if (collapseTimerRef.current) {
        clearTimeout(collapseTimerRef.current)
        collapseTimerRef.current = null
      }
    }
  }, [sidebarOpen, shouldMountBody, isSidebarPageBusy])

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
      if (collapseTimerRef.current) {
        clearTimeout(collapseTimerRef.current)
        collapseTimerRef.current = null
      }
      for (const wcId of registeredWcIdsRef.current.values()) {
        unregisterSidebarWcId(wcId)
      }
      registeredWcIdsRef.current.clear()
      for (const entry of lifecycleEntriesRef.current.values()) {
        if (entry.timer) clearTimeout(entry.timer)
        if (entry.unmountTimer) clearTimeout(entry.unmountTimer)
        entry.timer = null
        entry.unmountTimer = null
      }
      lifecycleEntriesRef.current.clear()
      notReadySinceRef.current.clear()
      activityCountsRef.current.clear()
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
  }, [])

  // 全局 dragend/drop/dragleave/keydown 监听：防止拖拽取消或在外部释放时拖拽状态残留
  useEffect(() => {
    const handleDragEndOrDrop = (event?: DragEvent) => {
      if (event?.dataTransfer?.types.includes('Files')) {
        event.preventDefault()
      }
      setIsExternalFileDragging(false)
      if (useWorkbenchStore.getState().draggingNodes) {
        useWorkbenchStore.getState().setDraggingNodes(null)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleDragEndOrDrop()
      }
    }
    const handleWindowDragLeave = (e: DragEvent) => {
      if (
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= window.innerWidth ||
        e.clientY >= window.innerHeight
      ) {
        handleDragEndOrDrop()
      }
    }
    // 捕获阶段只清外部文件状态：树节点/编辑器的 drop 会 stopPropagation，
    // 冒泡监听收不到事件时会留下透明遮罩挡住 AI Webview。
    const handleExternalDrop = () => {
      // 等本轮 drop 的 React 处理完成后再卸载感应层，避免在事件派发中途改 DOM。
      window.setTimeout(() => setIsExternalFileDragging(false), 0)
    }
    const handleWindowDragOver = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) {
        event.preventDefault()
      }
    }
    const handlePointerDown = () => {
      setIsExternalFileDragging(false)
      if (useWorkbenchStore.getState().draggingNodes) {
        useWorkbenchStore.getState().setDraggingNodes(null)
      }
    }

    window.addEventListener('dragend', handleDragEndOrDrop)
    window.addEventListener('drop', handleDragEndOrDrop)
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('dragleave', handleWindowDragLeave)
    window.addEventListener('dragover', handleWindowDragOver)
    document.addEventListener('drop', handleExternalDrop, true)
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      window.removeEventListener('dragend', handleDragEndOrDrop)
      window.removeEventListener('drop', handleDragEndOrDrop)
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('dragleave', handleWindowDragLeave)
      window.removeEventListener('dragover', handleWindowDragOver)
      document.removeEventListener('drop', handleExternalDrop, true)
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [])

  const handleInsertReply = useCallback(
    async (p: ReplyPayload): Promise<void> => {
      if (!p?.replyMd) return
      const last = lastInsertRef.current.get(p.platformId)
      if (last && last.hash === p.replyHash && Date.now() - last.at < 1500) return // 双击防抖
      lastInsertRef.current.set(p.platformId, { hash: p.replyHash, at: Date.now() })
      await insertReplyIntoActiveMarkdown(p.replyMd, {
        conversationUrl: p.conversationUrl,
        platformId: p.platformId
      })
    },
    [insertReplyIntoActiveMarkdown]
  )

  const handleSaveReply = useCallback(
    async (p: ReplyPayload): Promise<void> => {
      if (!p?.replyMd) return
      await saveReplyAsNewMarkdown(p.replyMd, {
        platformId: p.platformId,
        title: p.title,
        conversationUrl: p.conversationUrl
      })
    },
    [saveReplyAsNewMarkdown]
  )

  /**
   * Gemini Canvas「存为文档」：收到注入脚本回传的 copy 菜单项坐标后，
   * 走 sendMouseClick 真实点击原生复制项 → 轮询剪贴板 → Turndown → 存为新文档。
   */
  const handleCanvasSave = useCallback(
    async (modelId: string, p: CanvasSavePayload): Promise<void> => {
      const ref = sidebarRefs.current.get(modelId)
      const webview = ref?.getWebview?.()
      if (!webview || !window.api?.sendMouseClick) return
      const wcId = webview.getWebContentsId()
      const clipboardBefore = (await window.api.readClipboardText?.().catch(() => '')) || ''
      const click = await window.api.sendMouseClick(wcId, p.x, p.y)
      if (!click?.success) return
      // 轮询剪贴板等 Gemini 写入完成（toast 出现与否不可靠，以剪贴板变化为准）
      const deadline = Date.now() + 6000
      let md = ''
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 250))
        const html = (await window.api.readClipboardHTML?.().catch(() => '')) || ''
        const text = (await window.api.readClipboardText?.().catch(() => '')) || ''
        if (html && html.trim().length > 100 && html !== clipboardBefore) {
          try { md = canvasSaveTurndown.turndown(html).trim() } catch { /* 转 md 失败用 text */ }
          if (md) break
        }
        if (text && text.trim().length > 100 && text !== clipboardBefore) {
          md = text.trim()
          break
        }
      }
      if (!md) return
      await saveReplyAsNewMarkdown(md, {
        platformId: modelId,
        title: p.title || document.title || '',
        conversationUrl: webview.getURL?.() || ''
      })
    },
    [saveReplyAsNewMarkdown]
  )

  useEffect(() => {
    if (!shouldMountBody) return
    const cleanups: Array<() => void> = []
    mountedSidebarModels.forEach((modelId) => {
      const ref = sidebarRefs.current.get(modelId)
      const webview = ref?.getWebview?.()
      if (webview) {
        cleanups.push(
          attachWorkbenchReplyButtons(
            webview,
            modelId,
            (p) => void handleInsertReply(p),
            (p) => void handleSaveReply(p),
            (p) => void handleCanvasSave(modelId, p)
          )
        )
      }
    })
    return () => cleanups.forEach((fn) => fn())
  }, [shouldMountBody, mountedSidebarModels, handleInsertReply, handleSaveReply, handleCanvasSave])

  // 切换平台：模型记忆按槽位归属，切到未挂载过的平台时加入挂载集合
  const handleModelChange = useCallback(
    (modelId: string) => {
      setSlotAiModel(slotId, modelId)
      setMountedSidebarModels((prev) => new Set(prev).add(modelId))
    },
    [setSlotAiModel, slotId]
  )

  // 笔记属性里的来源会话：切到对应平台并直接加载该会话地址
  useEffect(() => {
    if (!pendingConversationOpen) return
    const { platformId, url, token, target } = pendingConversationOpen
    if (target !== slotId) return
    consumeConversationOpen(token)
    if (!availableModels.some((model) => model.id === platformId)) return
    setSlotAiModel(slotId, platformId)
    setMountedSidebarModels((prev) => new Set(prev).add(platformId))
    setConversationTarget({ platformId, url })
  }, [pendingConversationOpen, availableModels, consumeConversationOpen, setSlotAiModel, slotId])

  // 等卡片挂载完成后加载目标会话：侧边栏可能已停在该平台但开着别的会话，
  // 仅改 url prop 不会触发导航，这里显式比对并 loadURL。
  useEffect(() => {
    if (!conversationTarget) return
    let cancelled = false
    const { platformId, url } = conversationTarget
    const normalize = (raw: string): string => {
      try {
        const parsed = new URL(raw)
        return parsed.origin + parsed.pathname
      } catch {
        return raw
      }
    }
    beginSidebarActivity(platformId)
    conversationPlatformRef.current = platformId
    void (async () => {
      try {
        for (let attempt = 0; attempt < 40; attempt++) {
          if (cancelled) return
          const ref = await ensureSidebarLive(platformId)
          if (cancelled) return
          if (ref) {
            let current = ''
            try {
              current = ref.getCurrentUrl()
            } catch {
              current = ''
            }
            if (current) {
              if (normalize(current) !== normalize(url)) ref.loadURL(url)
              setConversationTarget(null)
              return
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
        if (!cancelled) setConversationTarget(null)
      } finally {
        if (conversationPlatformRef.current === platformId) {
          conversationPlatformRef.current = null
        }
        endSidebarActivity(platformId)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [conversationTarget, ensureSidebarLive, beginSidebarActivity, endSidebarActivity])

  // 向本栏网页平台的输入框注入文本（不发送）；平台未就绪时按现有语义给出错误提示。
  const insertPromptIntoWebview = useCallback(
    async (modelId: string, prompt: string): Promise<void> => {
      const modelName = availableModels.find((m) => m.id === modelId)?.name ?? modelId
      beginSidebarActivity(modelId)
      try {
        const ref = await ensureSidebarLive(modelId)
        if (!ref) {
          showToast('error', `${modelName} 页面未就绪，请稍后重试`)
          return
        }
        const result = await ref.insertText(prompt)
        if (!result.success) {
          showToast('error', `${modelName} 输入框未就绪，请稍后重试`)
        }
      } catch (error) {
        console.warn(`[workbench-lifecycle] insert prompt failed ${modelId}:`, error)
        showToast('error', `${modelName} 文本注入失败，请稍后重试`)
      } finally {
        endSidebarActivity(modelId)
      }
    },
    [availableModels, beginSidebarActivity, endSidebarActivity, ensureSidebarLive, showToast]
  )

  useEffect(() => {
    const handleInsertPrompt = (e: Event) => {
      const customEvent = e as CustomEvent<{ prompt: string; target?: KbSlotId }>
      const prompt = customEvent.detail?.prompt
      if (!prompt) return
      if (customEvent.detail?.target !== slotId) return

      if (!currentModel) {
        showToast('error', '未选择 AI 模型')
        return
      }

      void insertPromptIntoWebview(currentModel.id, prompt)
    }

    window.addEventListener('workbench:insert-prompt', handleInsertPrompt)
    return () => {
      window.removeEventListener('workbench:insert-prompt', handleInsertPrompt)
    }
  }, [
    currentModel,
    slotId,
    insertPromptIntoWebview,
    showToast
  ])

  // 监听 Agent 消息区右键「在侧边聊天中提问」：目标槽位必为网页 AI 类型，
  // 路由（focusSlotType）已在事件派发前完成，这里只负责注入到当前平台。
  useEffect(() => {
    const handleAskWebview = (e: Event) => {
      const customEvent = e as CustomEvent<WorkbenchAskWebviewDetail>
      const text = customEvent.detail?.text?.trim()
      if (!text) return
      if (customEvent.detail?.target !== slotId) return

      if (!currentModel) {
        showToast('error', '未选择 AI 模型')
        return
      }

      void insertPromptIntoWebview(currentModel.id, text)
    }

    window.addEventListener(WORKBENCH_ASK_WEBVIEW_EVENT, handleAskWebview)
    return () => {
      window.removeEventListener(WORKBENCH_ASK_WEBVIEW_EVENT, handleAskWebview)
    }
  }, [
    currentModel,
    slotId,
    insertPromptIntoWebview,
    showToast
  ])

  // 「在侧边栏中提问」的路由已提升为 WorkbenchPage 级单例（routeAskSidebarToSlot）：
  // 实例级订阅会在槽位从未使用 ai 类型的窗口期形成无监听者死路（独立审核 P1-3）。

  const uploadFilesToCurrentModel = useCallback(
    async (rawFiles: FileUploadData[], skippedFolders: string[] = []): Promise<void> => {
      if (rawFiles.length === 0) return
      const workspacePath = useWorkbenchStore.getState().workspacePath
      // 批内去重：同一文件可能经文件树节点 / OS 拖入 / text/plain 三条路径
      // 同时到达，先按归一化绝对路径合并，再决定是否真正上传。
      const filesToUpload = dedupeByKey(rawFiles, (f) => f.filePath, workspacePath)
      if (filesToUpload.length < rawFiles.length) {
        const dupCount = rawFiles.length - filesToUpload.length
        console.warn(`[workbench-upload] 批内重复文件已过滤 ${dupCount} 个`)
      }
      const activeLock = uploadingRef.current
      if (activeLock && Date.now() - activeLock.startedAt < UPLOAD_LOCK_STALE_MS) {
        showToast('info', '正在上传上一批文件，请稍候')
        return
      }
      if (activeLock) {
        console.warn('[workbench-upload] 上传锁超时未释放，已自动接管', {
          ageMs: Date.now() - activeLock.startedAt
        })
      }
      const uploadId = uploadGenerationRef.current + 1
      uploadGenerationRef.current = uploadId
      uploadingRef.current = { id: uploadId, startedAt: Date.now() }
      setIsUploading(true)
      const isCurrentUpload = (): boolean => uploadGenerationRef.current === uploadId
      const activityModelId = currentModel?.id
      if (activityModelId) beginSidebarActivity(activityModelId)

      try {
        // 当前文档有未保存修改时，先确认落盘成功，确保 AI 收到完整的最新文件
        const normActive = activeFilePath ? activeFilePath.replace(/\\/g, '/').toLowerCase() : ''
        const activeName = normActive.split('/').pop()
        const includesActiveFile =
          isDirty &&
          Boolean(normActive) &&
          filesToUpload.some((f) => {
            const normFile = f.filePath.replace(/\\/g, '/').toLowerCase()
            return normFile.endsWith(normActive) || (activeName !== undefined && f.fileName.toLowerCase() === activeName)
          })
        if (includesActiveFile) {
          const saved = await saveActiveFile()
          if (!isCurrentUpload()) return
          if (!saved.saved) {
            showToast('error', '当前文件保存失败，未发送到 AI')
            return
          }
        }

        if (!currentModel) {
          showToast('error', '未选择 AI 模型')
          return
        }

        const activeRef = await ensureSidebarLive(currentModel.id)
        if (!isCurrentUpload()) return
        if (!activeRef) {
          showToast('error', `${currentModel.name} 页面唤醒失败，请稍后重试`)
          return
        }

        // 上传前查重：页面里已存在同名附件的条目直接跳过，避免重复上传。
        let pendingFiles = filesToUpload
        try {
          const modelSelectors = defaultSelectors.models[currentModel.id]
          const webview = activeRef.getWebview?.()
          if (modelSelectors && webview) {
            const stateScript = generateFileUploadStateScript(
              modelSelectors,
              filesToUpload.map((f) => f.fileName)
            )
            const state = (await webview.executeJavaScript(stateScript)) as {
              missingNames?: string[]
              matchedNames?: string[]
              attachmentCount?: number
            }
            const missing = new Set((state.missingNames || []).map((n) => n.toLowerCase()))
            const matched = new Set((state.matchedNames || []).map((n) => n.toLowerCase()))
            if (matched.size > 0) {
              pendingFiles = filesToUpload.filter((f) =>
                missing.size > 0
                  ? missing.has(f.fileName.toLowerCase())
                  : !matched.has(f.fileName.toLowerCase())
              )
            }
            if (pendingFiles.length < filesToUpload.length) {
              showToast('info', `已跳过 ${filesToUpload.length - pendingFiles.length} 个重复文件`)
            }
            if (pendingFiles.length === 0) return
          }
        } catch {
          // 检测脚本失败不阻断上传，维持原有逐个上传流程。
          pendingFiles = filesToUpload
        }

        let successCount = 0
        let failCount = 0
        const errors: string[] = []
        const skippedNote = skippedFolders.length > 0 ? `；已跳过 ${skippedFolders.length} 个文件夹` : ''

        for (let i = 0; i < pendingFiles.length; i++) {
          if (!isCurrentUpload()) return
          const file = pendingFiles[i]
          showToast(
            'info',
            `正在上传 (${i + 1}/${pendingFiles.length})`,
            0
          )

          let res = await activeRef.uploadFile(file)
          if (!isCurrentUpload()) return

          // 若遇到 Webview 刚挂载尚未就绪，短暂重试等待 dom-ready（最多重试 3 次，间隔 600ms）
          if (!res.success && res.error?.includes('未就绪')) {
            for (let retry = 0; retry < 3; retry++) {
              await new Promise((r) => setTimeout(r, 600))
              if (!isCurrentUpload()) return
              res = await activeRef.uploadFile(file)
              if (!isCurrentUpload()) return
              if (res.success) break
            }
          }

          if (res.success) {
            successCount++
          } else {
            failCount++
            errors.push(`${file.fileName}: ${res.error || '上传失败'}`)
          }

          if (i < pendingFiles.length - 1) {
            await new Promise((r) => setTimeout(r, 150))
          }
        }

        if (!isCurrentUpload()) return
        if (failCount === 0) {
          showToast(
            'success',
            pendingFiles.length === 1
              ? `上传完成${skippedNote}`
              : `上传完成 (${successCount}/${pendingFiles.length})${skippedNote}`
          )
        } else if (successCount === 0) {
          console.warn('[workbench-upload] 全部上传失败', errors)
          showToast(
            'error',
            (pendingFiles.length === 1
              ? `上传失败：${pendingFiles[0].fileName}`
              : `上传失败 (${failCount} 个文件)`) + skippedNote
          )
        } else {
          console.warn('[workbench-upload] 部分上传失败', errors)
          showToast(
            'info',
            `已上传 ${successCount}/${pendingFiles.length}，${failCount} 个失败${skippedNote}`
          )
        }
      } catch (err) {
        console.error('[workbench-upload] 上传发生异常', err)
        if (isCurrentUpload()) showToast('error', '上传发生异常，请重试')
      } finally {
        if (uploadingRef.current?.id === uploadId) {
          uploadingRef.current = null
          setIsUploading(false)
        }
        if (activityModelId) endSidebarActivity(activityModelId)
      }
    },
    [
      activeFilePath,
      currentModel,
      isDirty,
      saveActiveFile,
      showToast,
      ensureSidebarLive,
      beginSidebarActivity,
      endSidebarActivity
    ]
  )

  /** 只停止当前批次的等待，不强行中断已派发的拖拽。 */
  const stopWaitingForUpload = useCallback(() => {
    uploadGenerationRef.current += 1
    uploadingRef.current = null
    setIsUploading(false)
    setToast(null)
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    showToast('info', '已停止等待上传，可以重新拖入文件')
  }, [showToast])

  // 工具栏「发送到 AI」：直接上传当前完整文件，不再展开操作菜单
  useEffect(() => {
    const handleSendFile = (event: Event) => {
      const detail = (event as CustomEvent<WorkbenchSendFileDetail>).detail
      if (!detail?.filePath || !detail.fileName) return
      if (detail.target !== slotId) return
      runAfterPanePaint(() => {
        void uploadFilesToCurrentModel([
          {
            filePath: resolveAbsoluteFilePath(
              detail.filePath,
              useWorkbenchStore.getState().workspacePath
            ),
            fileName: detail.fileName,
            mimeType: getMimeType(detail.fileName),
            size: detail.size ?? 0
          }
        ])
      })
    }

    window.addEventListener(WORKBENCH_SEND_FILE_EVENT, handleSendFile)
    return () => window.removeEventListener(WORKBENCH_SEND_FILE_EVENT, handleSendFile)
  }, [slotId, uploadFilesToCurrentModel])

  /**
   * 图片右键「发送到 AI 侧边栏」：
   * - workbench-file:// 直接解析真实磁盘路径上传，不复制临时文件；
   * - blob:/data:/http(s):
   *   - 网页平台走 create-temp-upload-file 落临时目录，上传完即清理。
   */
  useEffect(() => {
    const handleSendImage = (event: Event) => {
      const detail = (event as CustomEvent<WorkbenchSendImageDetail>).detail
      const srcURL = detail?.srcURL?.trim()
      if (!srcURL) return
      if (detail.target !== slotId) return

      runAfterPanePaint(() => {
        void (async (): Promise<void> => {
          const isDataUrl = /^data:/i.test(srcURL)
          const isBlobUrl = /^blob:/i.test(srcURL)
          const nameFromUrl = (() => {
            if (isDataUrl || isBlobUrl) {
              return detail.fileName?.trim() || 'image'
            }
            try {
              const u = new URL(srcURL)
              const base = decodeURIComponent(u.pathname.split('/').pop() || '')
              return detail.fileName?.trim() || base || 'image.png'
            } catch {
              return detail.fileName?.trim() || 'image.png'
            }
          })()

          // workbench-file://：主进程解析白名单内真实路径，直接按文件上传
          if (srcURL.startsWith('workbench-file://')) {
            const resolved = await window.api.workbench.resolveFileUrl(srcURL)
            if (!resolved.success || !resolved.data?.filePath) {
              showToast('error', resolved.error || '无法解析图片路径')
              return
            }
            const filePath = resolved.data.filePath
            const fileName = filePath.split(/[/\\]/).pop() || nameFromUrl
            await uploadFilesToCurrentModel([
              { filePath, fileName, mimeType: getMimeType(fileName), size: 0 }
            ])
            return
          }

          // 其余协议：data: URL 直接本地解码（绕过 fetch/CSP），其它协议经 fetch 取字节
          let tempFilePath: string | null = null
          try {
            let blob = isDataUrl
              ? dataUrlToBlob(srcURL)
              : await fetch(srcURL).then((res) => {
                  if (!res.ok) throw new Error(`下载失败 ${res.status}`)
                  return res.blob()
                })
            let rawMime = (blob.type || getMimeType(nameFromUrl)).toLowerCase()
            if (rawMime === 'image/jpg') rawMime = 'image/jpeg'
            let mimeType = rawMime.startsWith('image/') ? rawMime : 'image/png'

            // SVG / BMP / ICO 等非通用视觉模型格式先栅格化为 PNG，确保 Agent 与网页平台都能识别
            if (!SUPPORTED_IMAGE_ATTACHMENT_MIMES.has(mimeType)) {
              try {
                blob = await rasterizeBlobToPngBlob(blob, isDataUrl ? srcURL : undefined)
                mimeType = 'image/png'
              } catch {
                // 栅格化失败时保留原格式继续尝试上传
              }
            }

            // 文件名补全扩展名，便于平台端识别图片类型
            const extFromMime = getImageExtFromMime(mimeType)
            const fileName = /\.[a-z0-9]+$/i.test(nameFromUrl)
              ? nameFromUrl
              : `${nameFromUrl}${extFromMime}`

            const temp = await window.api.createTempUploadFile({
              fileName,
              mimeType,
              data: await blob.arrayBuffer()
            })
            if (!temp.success || !temp.data) {
              showToast('error', temp.error || '准备图片失败')
              return
            }
            tempFilePath = temp.data.filePath
            await uploadFilesToCurrentModel([
              {
                filePath: temp.data.filePath,
                fileName: temp.data.fileName,
                mimeType: temp.data.mimeType || mimeType,
                size: temp.data.size ?? blob.size
              }
            ])
          } catch (err) {
            console.error('[workbench-upload] 图片发送失败', err)
            showToast('error', '发送图片到 AI 失败')
          } finally {
            if (tempFilePath) await window.api.cleanupUploadTemp(tempFilePath)
          }
        })()
      })
    }

    window.addEventListener(WORKBENCH_SEND_IMAGE_EVENT, handleSendImage)
    return () => window.removeEventListener(WORKBENCH_SEND_IMAGE_EVENT, handleSendImage)
  }, [slotId, showToast, uploadFilesToCurrentModel])

  const handleDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setIsExternalFileDragging(false)

      // markdown 块拖拽（编辑器侧菜单 chip）优先于文件上传分支：
      // 载荷不是文件，走 caret 感知文本注入（不覆盖输入框既有草稿）。
      const markdownDrag = peekMarkdownBlockDrag()
      if (markdownDrag?.text) {
        const modelId = currentModelIdRef.current
        if (!modelId) return
        const ref = sidebarRefs.current.get(modelId)
        if (!ref) {
          showToast('error', '网页 AI 面板尚未就绪，请稍后重试')
          return
        }
        const webview = ref.getWebview()
        let point: { x: number; y: number } | undefined
        if (webview) {
          const rect = webview.getBoundingClientRect()
          let zoom = 1
          try { zoom = webview.getZoomFactor() || 1 } catch { zoom = 1 }
          point = {
            x: (e.clientX - rect.left) / zoom,
            y: (e.clientY - rect.top) / zoom
          }
        }
        const result = await ref.insertTextAtPoint(markdownDrag.text, point)
        if (!result.success) {
          showToast('error', result.error ? `注入失败：${result.error}` : '注入输入框失败，请确认已登录且页面已加载完成')
        }
        return
      }

      const activeLock = uploadingRef.current
      if (activeLock && Date.now() - activeLock.startedAt < UPLOAD_LOCK_STALE_MS) {
        showToast('info', '正在上传上一批文件，请稍候')
        return
      }

      let filesToUpload: FileUploadData[] = []
      let skippedFolders: string[] = []
      const workspacePath = useWorkbenchStore.getState().workspacePath
      const dragTypes = e.dataTransfer ? Array.from(e.dataTransfer.types) : []
      const hasExternalFiles = dragTypes.includes('Files')
      const hasWorkspacePayload = dragTypes.includes('application/x-multichat-workspace-files')

      // 外部文件拖拽优先，避免上一次拖拽残留的 draggingNodes 劫持本次上传。
      const currentDragging = hasExternalFiles && !hasWorkspacePayload
        ? null
        : useWorkbenchStore.getState().draggingNodes
      if (currentDragging && currentDragging.length > 0) {
        const mapped = mapNodesToUploads(currentDragging)
        if (mapped.files.length === 0) {
          showToast('info', '暂不支持上传文件夹，请拖拽文件')
          setDraggingNodes(null)
          return
        }
        filesToUpload = mapped.files
        skippedFolders = mapped.skippedFolders
      } else if (e.dataTransfer) {
        const customData = e.dataTransfer.getData('application/x-multichat-workspace-files')
        if (customData) {
          try {
            const parsed = JSON.parse(customData) as Array<{
              path: string
              fullPath: string
              name: string
              isDirectory: boolean
              size?: number
              extension?: string
            }>
            const mapped = mapNodesToUploads(parsed)
            if (mapped.files.length === 0) {
              showToast('info', '暂不支持上传文件夹，请拖拽文件')
              return
            }
            filesToUpload = mapped.files
            skippedFolders = mapped.skippedFolders
          } catch {
            // ignore
          }
        }

        if (filesToUpload.length === 0 && e.dataTransfer.files?.length > 0) {
          const localPaths = collectLocalPaths(e.dataTransfer.files)
          if (localPaths.length > 0) {
            filesToUpload = Array.from(e.dataTransfer.files)
              .map((f) => ({
                filePath: extractLocalPath(f),
                fileName: f.name,
                mimeType: f.type || getMimeType(f.name),
                size: f.size || 0
              }))
              .filter((f) => Boolean(f.filePath))
          }
        }

        // text/plain 回退支持（单路径或多行路径拖拽）
        if (filesToUpload.length === 0) {
          const textPlain = e.dataTransfer.getData('text/plain')
          if (textPlain) {
            const lines = textPlain.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
            const resolvedList: FileUploadData[] = []
            for (const line of lines) {
              const absPath = resolveAbsoluteFilePath(line, workspacePath)
              const baseName = absPath.split(/[/\\]/).pop() || ''
              if (baseName && (absPath.includes('/') || absPath.includes('\\'))) {
                resolvedList.push({
                  filePath: absPath,
                  fileName: baseName,
                  mimeType: getMimeType(baseName),
                  size: 0
                })
              }
            }
            if (resolvedList.length > 0) {
              filesToUpload = resolvedList
            }
          }
        }
      }

      setDraggingNodes(null)
      if (filesToUpload.length === 0) {
        showToast('info', '未识别到可上传的文件')
        return
      }
      await uploadFilesToCurrentModel(filesToUpload, skippedFolders)
    },
    [setDraggingNodes, showToast, uploadFilesToCurrentModel]
  )

  // 侧边栏折叠或 AI 未在视野中时，右侧停靠条把拖拽节点转交给这里；
  // 目标解析已在派发端完成（focusSlotType 路由），这里只做严格匹配消费。
  useEffect(() => {
    const handleUploadNodes = (event: Event) => {
      const detail = (event as CustomEvent<WorkbenchUploadNodesDetail>).detail
      if (!detail?.nodes?.length) return
      if (detail.target !== slotId) return
      const mapped = mapNodesToUploads(detail.nodes)
      setDraggingNodes(null)
      if (mapped.files.length === 0) {
        showToast('info', '暂不支持上传文件夹，请拖拽文件')
        return
      }
      runAfterPanePaint(() => {
        void uploadFilesToCurrentModel(mapped.files, mapped.skippedFolders)
      })
    }

    window.addEventListener(WORKBENCH_UPLOAD_NODES_EVENT, handleUploadNodes)
    return () => {
      window.removeEventListener(WORKBENCH_UPLOAD_NODES_EVENT, handleUploadNodes)
    }
  }, [slotId, setDraggingNodes, showToast, uploadFilesToCurrentModel])

  // 覆盖层激活：文件拖拽（工作区文件树/系统文件）或 markdown 块拖拽。
  const isDraggingActive =
    Boolean(draggingNodes && draggingNodes.length > 0) ||
    isExternalFileDragging ||
    Boolean(markdownBlockDrag)

  if (!shouldMountBody) return null

  return (
    <div
      onDragEnter={(e) => {
        if (!draggingNodes && e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault()
          setIsExternalFileDragging(true)
        }
      }}
      className="flex flex-col h-full flex-1 min-w-0 bg-white dark:bg-gray-900 border-l border-black/5 dark:border-white/5 overflow-hidden relative"
    >
      {/* 浮动上传状态提示 */}
      {toast && (
        <div
          data-upload-toast
          className={`absolute top-28 left-1/2 -translate-x-1/2 max-w-[calc(100%-1.5rem)] px-4 py-2.5 rounded-xl text-body font-medium flex items-center gap-2 shadow-float z-popover notification-popup backdrop-blur-md transition-all ${
            toast.type === 'success'
              ? 'bg-white/90 border border-green-200 text-green-700 dark:bg-gray-800/95 dark:border-emerald-500/30 dark:text-emerald-300'
              : toast.type === 'error'
              ? 'bg-white/90 border border-red-200 text-red-700 dark:bg-gray-800/95 dark:border-rose-500/30 dark:text-rose-300'
              : 'bg-white/90 border border-blue-200 text-blue-700 dark:bg-gray-800/95 dark:border-blue-500/30 dark:text-blue-300'
          }`}
        >
          <AppIcon
            name={toast.type === 'success' ? 'check_circle' : toast.type === 'error' ? 'error' : 'info'}
            size={16}
            className={`flex-shrink-0 ${
              toast.type === 'success'
                ? 'text-green-500'
                : toast.type === 'error'
                ? 'text-red-500'
                : 'text-blue-500'
            }`}
          />
          <span className="min-w-0 break-words text-center leading-relaxed line-clamp-2">{toast.message}</span>
          {isUploading && (
            <button
              type="button"
              onClick={stopWaitingForUpload}
              className="shrink-0 px-2 py-1 rounded-md text-label font-medium text-blue-700 bg-blue-500/10 hover:bg-blue-500/20 transition-colors dark:text-blue-300"
            >
              停止等待
            </button>
          )}
        </div>
      )}

      <div className="flex-1 relative overflow-hidden bg-white dark:bg-gray-900">
        {/* 拖拽感应层：覆盖于 webview 上层，防止 guest webview 吞噬 host 拖拽事件（完全透明，无遮罩与提示，自然无感交互） */}
        {isDraggingActive && (
          <div
            onDragEnter={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onDragOver={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (e.dataTransfer) {
                try {
                  e.dataTransfer.dropEffect = 'copy'
                } catch {
                  // ignore
                }
              }
            }}
            onDragLeave={(e) => {
              e.preventDefault()
              e.stopPropagation()
              setIsExternalFileDragging(false)
            }}
            onDrop={handleDrop}
            className="absolute inset-0 z-popover bg-transparent cursor-copy"
          />
        )}

        {availableModels.map((model) => {
          if (!mountedSidebarModels.has(model.id)) return null
          const isCurrent = model.id === currentModel?.id
          return (
            <div
              key={model.id}
              className="h-full w-full"
              style={{ display: isCurrent ? 'block' : 'none' }}
            >
              <WebviewCard
                id={model.id}
                name={model.name}
                url={model.url}
                logo={model.logo}
                enabled={true}
                slotIndex={99}
                compact={true}
                isolated={true}
                flat={true}
                kbCompactHeader={true}
                captureContext="workbench"
                webviewInstanceId={
                  slotId === 'slot2'
                    ? `workbench-sidebar2-${model.id}`
                    : `workbench-sidebar-${model.id}`
                }
                onWebviewReady={(wcId) => {
                  const oldWcId = registeredWcIdsRef.current.get(model.id)
                  if (oldWcId && oldWcId !== wcId) unregisterSidebarWcId(oldWcId)
                  registeredWcIdsRef.current.set(model.id, wcId)
                  registerSidebarWcId(wcId, slotId)
                  void restorePreservedState(model.id)
                }}
                onModelChange={handleModelChange}
                headerLeading={headerLeading}
                headerActions={headerActions}
                ref={(ref) => {
                  if (ref) sidebarRefs.current.set(model.id, ref)
                  else {
                    sidebarRefs.current.delete(model.id)
                    const oldWcId = registeredWcIdsRef.current.get(model.id)
                    if (oldWcId) {
                      registeredWcIdsRef.current.delete(model.id)
                      unregisterSidebarWcId(oldWcId)
                    }
                  }
                }}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default memo(WorkbenchAiSidebar)
