import {
  useCallback,
  useEffect,
  forwardRef,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import { AppIcon } from '../icons/AppIcon'
import { PreviewFallbackState } from './WorkbenchPreviewChrome'
import { useWorkbenchStore } from '../../store/workbenchStore'
import { useWorkbenchPaneStoreApi } from '../../store/workbenchPaneContext'
import {
  IMAGE_SCALE_MAX,
  IMAGE_SCALE_MIN,
  zoomInImageScale,
  zoomOutImageScale
} from './workbenchImageUtils'
import type { ResolvedReaderTheme } from '../../../../shared/utils/readerTheme'

export type DrawioExportFormat = 'png' | 'svg' | 'jpg'

export const EXPORT_FORMAT_ICONS: Record<DrawioExportFormat, 'image' | 'code'> = {
  png: 'image',
  svg: 'code',
  jpg: 'image'
}

interface WorkbenchDrawioPreviewProps {
  filePath: string
  content: string
  isActive: boolean
  workspacePath: string
  theme: ResolvedReaderTheme['mode']
  onScaleChange: (scale: number) => void
  onExportingChange?: (format: DrawioExportFormat | null) => void
  onHistoryChange?: (history: { canUndo: boolean; canRedo: boolean }) => void
}

export interface WorkbenchDrawioPreviewHandle {
  exportAs: (format: DrawioExportFormat) => Promise<void>
  revertHistory: (direction: 'undo' | 'redo') => void
}

interface FrameMessage {
  type?: string
  requestId?: string
  message?: string
  payload?: string | Uint8Array
  deltaY?: number
  dx?: number
  dy?: number
  direction?: -1 | 1
}

const LOAD_DEBOUNCE_MS = 300
const WHEEL_ZOOM_THRESHOLD = 40
const EXPORT_TIMEOUT_MS = 30_000

const EMBED_EDITOR_ORIGIN = 'https://embed.diagrams.net'
const EMBED_EDITOR_URL = `${EMBED_EDITOR_ORIGIN}/?embed=1&proto=json&spin=1&noExitBtn=1&libraries=1`

export const EXPORT_FORMATS: Record<
  DrawioExportFormat,
  { extension: string; filterName: string }
> = {
  png: { extension: 'png', filterName: 'PNG 图片' },
  svg: { extension: 'svg', filterName: 'SVG 矢量图' },
  jpg: { extension: 'jpg', filterName: 'JPG 图片' }
}

interface EmbedEditorMessage {
  event?: string
  xml?: string
}

function parseEmbedMessage(data: unknown): EmbedEditorMessage | null {
  if (typeof data === 'string') {
    try {
      const parsed: unknown = JSON.parse(data)
      if (parsed && typeof parsed === 'object') return parsed as EmbedEditorMessage
    } catch {
      return null
    }
    return null
  }
  if (data && typeof data === 'object') return data as EmbedEditorMessage
  return null
}

function exportFileName(filePath: string, format: DrawioExportFormat): string {
  const base = (filePath.split('/').pop() || 'diagram').replace(/\.(drawio|dio)$/i, '')
  return `${base}.${EXPORT_FORMATS[format].extension}`
}

export const WorkbenchDrawioPreview = forwardRef<
  WorkbenchDrawioPreviewHandle,
  WorkbenchDrawioPreviewProps
>(function WorkbenchDrawioPreview({
  filePath,
  content,
  isActive,
  workspacePath,
  theme,
  onScaleChange,
  onExportingChange,
  onHistoryChange
}, ref): JSX.Element {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const editorIframeRef = useRef<HTMLIFrameElement | null>(null)
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const isActiveRef = useRef(isActive)
  isActiveRef.current = isActive
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)
  const activeFileOversized = useWorkbenchStore((s) => s.activeFileOversized)
  const frameReadyRef = useRef(false)
  const pendingLoadRef = useRef<{ xml: string; name: string } | null>(null)
  const themeRef = useRef(theme)
  themeRef.current = theme
  const loadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 隐藏 viewer 最近一批已下发渲染的 XML：编辑态不再持续同步内容，
  // 导出前若与此快照一致可跳过重新渲染，直接进入导出管线。
  const viewerXmlRef = useRef<string | null>(null)
  const exportLoadWaitersRef = useRef<
    Array<{ resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>
  >([])
  const exportRequestRef = useRef<{
    requestId: string
    resolve: (payload: string | Uint8Array) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  } | null>(null)
  const wheelAccumulatorRef = useRef(0)
  const scaleRef = useRef(1)
  const [scale, setScale] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [isDragging, setIsDragging] = useState(false)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errorMessage, setErrorMessage] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [exporting, setExporting] = useState<DrawioExportFormat | null>(null)
  const [notice, setNotice] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const [editing, setEditing] = useState(false)
  const [editSession, setEditSession] = useState(0)
  // 编辑器层就绪后才显现（工作台切换性能优化 1.6）：远程编辑器加载期间
  // 本地预览层保持可见先出图，编辑器 iframe 叠在上方 opacity-0 并行加载，
  // embed 协议 init 握手完成后才切换为可见可交互——切换 drawio 的首帧
  // 不再等待 embed.diagrams.net 的数秒加载。
  const [editorLayerVisible, setEditorLayerVisible] = useState(false)
  const editReadyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editingRef = useRef(false)
  editingRef.current = editing
  const contentRef = useRef(content)
  contentRef.current = content
  const filePathRef = useRef(filePath)
  filePathRef.current = filePath

  const canEdit = !activeFileReadOnly && !activeFileOversized
  const canEditRef = useRef(canEdit)
  canEditRef.current = canEdit

  const applyScale = useCallback(
    (next: number) => {
      const clamped = Math.min(IMAGE_SCALE_MAX, Math.max(IMAGE_SCALE_MIN, next))
      scaleRef.current = clamped
      setScale(clamped)
      onScaleChange(clamped)
    },
    [onScaleChange]
  )

  const postToFrame = useCallback((message: Record<string, unknown>) => {
    iframeRef.current?.contentWindow?.postMessage(message, '*')
  }, [])

  const flushLoad = useCallback(() => {
    const pending = pendingLoadRef.current
    if (!pending || !frameReadyRef.current) return
    pendingLoadRef.current = null
    setStatus('loading')
    viewerXmlRef.current = pending.xml
    postToFrame({
      type: 'drawio:load',
      xml: pending.xml,
      name: pending.name,
      theme: themeRef.current
    })
  }, [postToFrame])

  const scheduleLoad = useCallback(
    (xml: string, name: string) => {
      if (loadTimerRef.current) clearTimeout(loadTimerRef.current)
      loadTimerRef.current = setTimeout(() => {
        loadTimerRef.current = null
        pendingLoadRef.current = { xml, name }
        flushLoad()
      }, LOAD_DEBOUNCE_MS)
    },
    [flushLoad]
  )

  const rejectExportLoadWaiters = useCallback((error: Error): void => {
    const waiters = exportLoadWaitersRef.current
    exportLoadWaitersRef.current = []
    for (const waiter of waiters) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
  }, [])

  // 导出前确保隐藏 viewer 渲染的是当前内容：一致则直接进入导出管线，
  // 否则立即下发（绕过内容同步的 debounce）并等待 drawio:loaded 回执。
  const ensureViewerCurrent = useCallback((): Promise<void> => {
    const xml = contentRef.current
    if (viewerXmlRef.current === xml && frameReadyRef.current) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        exportLoadWaitersRef.current = exportLoadWaitersRef.current.filter(
          (waiter) => waiter.timer !== timer
        )
        reject(new Error('图表渲染超时'))
      }, EXPORT_TIMEOUT_MS)
      exportLoadWaitersRef.current.push({ resolve, reject, timer })
      if (loadTimerRef.current) {
        clearTimeout(loadTimerRef.current)
        loadTimerRef.current = null
      }
      const name = filePathRef.current.split('/').pop() || 'diagram'
      pendingLoadRef.current = { xml, name }
      flushLoad()
    })
  }, [flushLoad])

  useEffect(() => {
    const name = filePath.split('/').pop() || 'diagram'
    // 编辑器层已就绪（可见且接管内容）时跳过隐藏 viewer 的持续同步；
    // 编辑器还在后台加载（editing 但层未显现）时预览必须先出图——
    // 这里若按 editing 跳过，首次 load 的 debounce 计时器会被
    // enterEdit 引发的重跑清理掉，load 永远不发，预览要等编辑器
    // 10 秒超时退回后才补渲（2026-12-06 生产实证首帧 10.3s）。
    if (editing && editorLayerVisible) return
    scheduleLoad(content, name)
    return () => {
      if (loadTimerRef.current) {
        clearTimeout(loadTimerRef.current)
        loadTimerRef.current = null
      }
    }
  }, [content, editing, editorLayerVisible, filePath, scheduleLoad])

  useEffect(() => {
    if (frameReadyRef.current) postToFrame({ type: 'drawio:set-theme', theme })
  }, [postToFrame, theme])

  const sendEditorLoad = useCallback((): void => {
    const target = editorIframeRef.current?.contentWindow
    if (!target) return
    const name = filePathRef.current.split('/').pop() || 'diagram'
    target.postMessage(
      JSON.stringify({
        action: 'load',
        xml: contentRef.current,
        autosave: 1,
        title: name
      }),
      EMBED_EDITOR_ORIGIN
    )
  }, [])

  const handleEditorXml = useCallback(
    (xml: string): void => {
      if (!xml || typeof xml !== 'string') return
      const state = wbStoreApi.getState()
      if (state.activeFilePath !== filePathRef.current) return
      if (state.activeFileContent === xml) return
      // 快照由 store 的 updateActiveContent 统一记录
      state.updateActiveContent(xml)
      notifyHistoryRef.current?.()
    },
    [wbStoreApi]
  )

  const notifyHistoryRef = useRef<(() => void) | null>(null)

  const notifyHistory = useCallback((): void => {
    const state = wbStoreApi.getState()
    onHistoryChange?.({
      canUndo: state.canSnapshotUndo(),
      canRedo: state.canSnapshotRedo()
    })
  }, [onHistoryChange, wbStoreApi])
  notifyHistoryRef.current = notifyHistory

  const revertHistory = useCallback(
    (direction: 'undo' | 'redo'): void => {
      const state = wbStoreApi.getState()
      if (state.activeFilePath !== filePathRef.current) return
      if (!state.revertSnapshot(direction)) return
      const snapshot = wbStoreApi.getState().activeFileContent
      // 编辑画布同步回灌：load 会把该快照设为 drawio 的新基线，
      // 若编辑器随后回发 autosave echo，内容与 store 一致会被 handleEditorXml 短路，不会重复入栈。
      if (editingRef.current) {
        editorIframeRef.current?.contentWindow?.postMessage(
          JSON.stringify({ action: 'load', xml: snapshot, autosave: 1, title: filePathRef.current.split('/').pop() || 'diagram' }),
          EMBED_EDITOR_ORIGIN
        )
      }
      notifyHistoryRef.current?.()
    },
    [wbStoreApi]
  )

  const enterEdit = useCallback((): void => {
    if (!canEdit) return
    setNotice(null)
    setEditSession((value) => value + 1)
    setEditorLayerVisible(false)
    setEditing(true)
    if (editReadyTimerRef.current) clearTimeout(editReadyTimerRef.current)
    editReadyTimerRef.current = setTimeout(() => {
      editReadyTimerRef.current = null
      // 编辑会话尚未建立（无未保存改动），直接退回预览兜底
      setEditing(false)
      setEditorLayerVisible(false)
      setNotice({ kind: 'info', text: '编辑器需要联网，已切换到预览' })
    }, 10_000)
  }, [canEdit])

  // 文件切换或手动重载后默认直接进入编辑模式（只读/超大文件除外）；
  // 编辑器加载超时则自动退回预览，与离线兜底一致。
  useEffect(() => {
    scaleRef.current = 1
    setScale(1)
    setPan({ x: 0, y: 0 })
    setIsDragging(false)
    setStatus('loading')
    setErrorMessage('')
    setNotice(null)
    setEditing(false)
    setEditorLayerVisible(false)
    if (editReadyTimerRef.current) {
      clearTimeout(editReadyTimerRef.current)
      editReadyTimerRef.current = null
    }
    frameReadyRef.current = false
    pendingLoadRef.current = null
    viewerXmlRef.current = null
    rejectExportLoadWaiters(new Error('图表已切换'))
    if (canEditRef.current) enterEdit()
  }, [enterEdit, filePath, reloadKey, rejectExportLoadWaiters])

  useEffect(() => {
    const handleMessage = (event: MessageEvent<FrameMessage>): void => {
      // draw.io 嵌入编辑器（proto=json 字符串载荷）
      if (event.source === editorIframeRef.current?.contentWindow) {
        if (event.origin !== EMBED_EDITOR_ORIGIN) return
        const editorMessage = parseEmbedMessage(event.data)
        if (!editorMessage) return
        if (editorMessage.event === 'init') {
          if (editReadyTimerRef.current) {
            clearTimeout(editReadyTimerRef.current)
            editReadyTimerRef.current = null
          }
          sendEditorLoad()
          // init 握手完成即显现编辑器层：load 动作已随握手下发，
          // 画布首帧由编辑器自身 spin 动画覆盖（embed=1&spin=1）。
          setEditorLayerVisible(true)
          return
        }
        if (
          editorMessage.event === 'save' ||
          editorMessage.event === 'autosave'
        ) {
          if (typeof editorMessage.xml === 'string') {
            // 保活门控：隐藏视图的 embed 编辑器 autosave 仍在跑，
            // 隐藏态不得向真实 store 写回（串写当前活动文件，2.6）
            if (!isActiveRef.current) return
            handleEditorXml(editorMessage.xml)
          }
          return
        }
        return
      }

      if (event.source !== iframeRef.current?.contentWindow) return
      const data = event.data
      if (!data || typeof data.type !== 'string') return

      if (data.type === 'drawio:ready') {
        frameReadyRef.current = true
        postToFrame({ type: 'drawio:set-theme', theme: themeRef.current })
        flushLoad()
        return
      }
      if (data.type === 'drawio:loaded') {
        setStatus('ready')
        const waiters = exportLoadWaitersRef.current
        exportLoadWaitersRef.current = []
        for (const waiter of waiters) {
          clearTimeout(waiter.timer)
          waiter.resolve()
        }
        return
      }
      if (data.type === 'drawio:fitted') {
        setPan({ x: 0, y: 0 })
        applyScale(1)
        return
      }
      if (data.type === 'drawio:error') {
        setStatus('error')
        setErrorMessage(data.message || '图表渲染失败')
        rejectExportLoadWaiters(new Error(data.message || '图表渲染失败'))
        return
      }
      if (data.type === 'drawio:export') {
        const request = exportRequestRef.current
        if (!request || request.requestId !== data.requestId) return
        exportRequestRef.current = null
        clearTimeout(request.timer)
        if (data.payload === undefined) {
          request.reject(new Error('导出结果为空'))
          return
        }
        request.resolve(data.payload)
        return
      }
      if (data.type === 'drawio:export-error') {
        const request = exportRequestRef.current
        if (!request || request.requestId !== data.requestId) return
        exportRequestRef.current = null
        clearTimeout(request.timer)
        request.reject(new Error(data.message || '导出失败'))
        return
      }
      if (data.type === 'drawio:wheel') {
        const delta = Number(data.deltaY) || 0
        wheelAccumulatorRef.current += delta
        if (Math.abs(wheelAccumulatorRef.current) < WHEEL_ZOOM_THRESHOLD) return
        const direction = wheelAccumulatorRef.current < 0 ? 1 : -1
        wheelAccumulatorRef.current = 0
        applyScale(
          direction > 0
            ? zoomInImageScale(scaleRef.current)
            : zoomOutImageScale(scaleRef.current)
        )
        return
      }
      if (data.type === 'drawio:pan') {
        setPan((current) => ({
          x: current.x + (Number(data.dx) || 0),
          y: current.y + (Number(data.dy) || 0)
        }))
        return
      }
      if (data.type === 'drawio:pan-start') {
        setIsDragging(true)
        return
      }
      if (data.type === 'drawio:pan-end') {
        setIsDragging(false)
        return
      }
      if (data.type === 'drawio:dblclick') {
        setPan({ x: 0, y: 0 })
        applyScale(Math.abs(scaleRef.current - 1) < 0.05 ? 2 : 1)
        return
      }
      if (data.type === 'drawio:zoom-step') {
        applyScale(
          data.direction === -1
            ? zoomOutImageScale(scaleRef.current)
            : zoomInImageScale(scaleRef.current)
        )
        return
      }
      if (data.type === 'drawio:zoom-reset') {
        setPan({ x: 0, y: 0 })
        applyScale(1)
      }
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [applyScale, flushLoad, handleEditorXml, rejectExportLoadWaiters, sendEditorLoad])

  useEffect(() => {
    if (status !== 'ready') return
    postToFrame({
      type: 'drawio:cursor',
      cursor: isDragging ? 'grabbing' : scale > 1.001 ? 'grab' : 'default'
    })
  }, [isDragging, postToFrame, scale, status])

  useEffect(() => {
    if (!notice || notice.kind === 'error') return
    const timer = setTimeout(() => setNotice(null), 3200)
    return () => clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    if (!isActive) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (editing) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.key === '=' || event.key === '+' || event.code === 'NumpadAdd') {
        event.preventDefault()
        applyScale(zoomInImageScale(scaleRef.current))
      } else if (event.key === '-' || event.code === 'NumpadSubtract') {
        event.preventDefault()
        applyScale(zoomOutImageScale(scaleRef.current))
      } else if (event.key === '0' || event.code === 'Numpad0') {
        event.preventDefault()
        setPan({ x: 0, y: 0 })
        applyScale(1)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [applyScale, editing, isActive])

  useEffect(() => {
    return () => {
      if (editReadyTimerRef.current) {
        clearTimeout(editReadyTimerRef.current)
        editReadyTimerRef.current = null
      }
      const waiters = exportLoadWaitersRef.current
      exportLoadWaitersRef.current = []
      for (const waiter of waiters) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error('预览已关闭'))
      }
      const request = exportRequestRef.current
      if (!request) return
      exportRequestRef.current = null
      clearTimeout(request.timer)
      request.reject(new Error('预览已关闭'))
    }
  }, [])

  const zoomBy = useCallback(
    (direction: -1 | 1) => {
      applyScale(
        direction > 0
          ? zoomInImageScale(scaleRef.current)
          : zoomOutImageScale(scaleRef.current)
      )
    },
    [applyScale]
  )

  const reset = useCallback((): void => {
    setPan({ x: 0, y: 0 })
    applyScale(1)
    postToFrame({ type: 'drawio:fit' })
  }, [applyScale, postToFrame])

  const exportAs = useCallback(
    async (format: DrawioExportFormat): Promise<void> => {
      if (exportRequestRef.current) {
        throw new Error('已有导出任务进行中')
      }
      const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      setExporting(format)
      try {
        // 编辑态下隐藏 viewer 不再跟随内容同步，先补齐最新渲染再导出
        await ensureViewerCurrent()
        if (!frameReadyRef.current || !iframeRef.current?.contentWindow) {
          throw new Error('图表尚未就绪')
        }
        const payload = await new Promise<string | Uint8Array>((resolve, reject) => {
          const timer = setTimeout(() => {
            if (exportRequestRef.current?.requestId !== requestId) return
            exportRequestRef.current = null
            reject(new Error('导出超时'))
          }, EXPORT_TIMEOUT_MS)
          exportRequestRef.current = { requestId, resolve, reject, timer }
          postToFrame({ type: 'drawio:export', format, requestId })
        })
        const fileName = exportFileName(filePath, format)
        const info = EXPORT_FORMATS[format]
        const result = await window.api.workbench.saveBinaryAs(
          workspacePath,
          {
            defaultFileName: fileName,
            data:
              typeof payload === 'string'
                ? new TextEncoder().encode(payload)
                : payload,
            title: '导出图表',
            filters: [{ name: info.filterName, extensions: [info.extension] }]
          }
        )
        if (!result.success) throw new Error(result.error || '保存失败')
      } finally {
        setExporting(null)
      }
    },
    [ensureViewerCurrent, filePath, postToFrame, workspacePath]
  )

  const handleExport = useCallback(
    async (format: DrawioExportFormat): Promise<void> => {
      setNotice(null)
      try {
        await exportAs(format)
      } catch (error) {
        console.error('[drawio] 导出失败:', error)
        setNotice({
          kind: 'error',
          text: `导出失败：${error instanceof Error ? error.message : '未知错误'}`
        })
      }
    },
    [exportAs]
  )

  useImperativeHandle(
    ref,
    () => ({
      exportAs: handleExport,
      revertHistory
    }),
    [handleExport, revertHistory]
  )

  useEffect(() => {
    onExportingChange?.(exporting)
  }, [exporting, onExportingChange])

  useEffect(() => {
    notifyHistory()
  }, [filePath, notifyHistory])

  const frameSrc = useMemo(() => {
    const base = window.location.href.split('#')[0].split('?')[0]
    return new URL('./drawio/viewer.html', base).toString()
  }, [])

  if (status === 'error') {
    return (
      <PreviewFallbackState
        icon={
          <div className="w-16 h-16 rounded-2xl bg-accent-orange/10 flex items-center justify-center text-accent-orange mb-4">
            <AppIcon name="diagram_flow_vertical" size={24} />
          </div>
        }
        title="图表渲染失败"
        description={errorMessage || '请检查 drawio 文件内容是否完整。'}
        actionLabel="重新加载"
        actionIcon="refresh"
        onAction={() => setReloadKey((value) => value + 1)}
      />
    )
  }

  const ready = status === 'ready'
  const toolBtnClass =
    'flex h-7 w-7 items-center justify-center rounded-lg text-overlay-fg transition-colors hover:bg-overlay-control-hover hover:text-overlay-fg-strong disabled:opacity-35 disabled:hover:bg-transparent'

  return (
    <div className="reader-canvas-surface relative flex-1 h-full overflow-hidden">
      <div
        className={`absolute inset-0 overflow-hidden ${
          isDragging ? 'cursor-grabbing' : scale > 1.001 ? 'cursor-grab' : 'cursor-default'
        }`}
      >
        <iframe
          key={`${filePath}-${reloadKey}`}
          ref={iframeRef}
          src={frameSrc}
          title="draw.io 图表预览"
          sandbox="allow-scripts allow-same-origin"
          className="h-full w-full border-0"
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale})`,
            transformOrigin: 'center center',
            transition: isDragging ? 'none' : 'transform 120ms ease-out'
          }}
        />
      </div>
      {/* draw.io 编辑器自身绘制固定浅色画布，遮罩保持同色以免加载瞬间闪出应用主题。 */}
      {editing && (
        <div
          className={`absolute inset-0 bg-white transition-opacity duration-150 ${
            editorLayerVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
        >
          <iframe
            key={`editor-${filePath}-${editSession}`}
            ref={editorIframeRef}
            src={EMBED_EDITOR_URL}
            title="draw.io 图表编辑器"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
            className="h-full w-full border-0 bg-white"
          />
        </div>
      )}
      {status === 'loading' && !editing && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-surface-panel">
          <div className="flex items-center gap-2 rounded-lg bg-surface-elevated px-3 py-2 text-label text-fg-muted shadow-sm">
            <AppIcon name="progress_activity" size={18} className="animate-spin" />
            <span>正在渲染图表</span>
          </div>
        </div>
      )}
      {exporting && (
        <div className="pointer-events-none absolute bottom-16 left-1/2 z-dropdown -translate-x-1/2 rounded-full bg-overlay-control px-3 py-1.5 text-label text-overlay-fg">
          正在导出 {exporting.toUpperCase()}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className={`absolute bottom-16 left-1/2 z-dropdown flex -translate-x-1/2 items-center gap-2 rounded-lg px-3 py-1.5 text-label shadow-lg ${
            notice.kind === 'error' ? 'bg-danger-fill text-on-fill' : 'bg-overlay-control text-overlay-fg-strong'
          }`}
        >
          <AppIcon name={notice.kind === 'error' ? 'error' : 'info'} size={16} />
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className={`ml-1 rounded p-0.5 ${
              notice.kind === 'error' ? 'hover:bg-on-fill/15' : 'hover:bg-overlay-control-hover'
            }`}
            title="关闭"
            aria-label="关闭提示"
          >
            <AppIcon name="close" size={15} />
          </button>
        </div>
      )}
      {!editing && (
      <div
        data-drawio-toolbar="bottom"
        className="absolute bottom-4 left-1/2 z-dropdown flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-overlay-border bg-overlay-control px-2 py-1.5 text-overlay-fg-strong shadow-2xl"
      >
        <button
          type="button"
          onClick={() => zoomBy(-1)}
          disabled={!ready || scale <= IMAGE_SCALE_MIN}
          className={toolBtnClass}
          title="缩小 (-)"
          aria-label="缩小"
        >
          <AppIcon name="zoom_out" size={16} />
        </button>
        <button
          type="button"
          onClick={reset}
          disabled={!ready}
          className="h-7 min-w-[46px] rounded-lg px-1.5 text-label font-medium tabular-nums text-overlay-fg transition-colors hover:bg-overlay-control-hover hover:text-overlay-fg-strong disabled:opacity-35 disabled:hover:bg-transparent"
          title="适应窗口并复位 (0)"
        >
          {Math.round(scale * 100)}%
        </button>
        <button
          type="button"
          onClick={() => zoomBy(1)}
          disabled={!ready || scale >= IMAGE_SCALE_MAX}
          className={toolBtnClass}
          title="放大 (+)"
          aria-label="放大"
        >
          <AppIcon name="zoom_in" size={16} />
        </button>
        <button
          type="button"
          onClick={reset}
          disabled={!ready}
          className={toolBtnClass}
          title="适应窗口 (0)"
          aria-label="适应窗口"
        >
          <AppIcon name="center_focus_strong" size={16} />
        </button>
      </div>
      )}
    </div>
  )
})
