import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { AppIcon } from '../icons/AppIcon'
import { PreviewFallbackState } from './WorkbenchPreviewChrome'
import {
  IMAGE_SCALE_MAX,
  IMAGE_SCALE_MIN,
  zoomInImageScale,
  zoomOutImageScale
} from './workbenchImageUtils'

type DrawioExportFormat = 'png' | 'svg' | 'jpg'

const EXPORT_FORMAT_ICONS: Record<DrawioExportFormat, 'image' | 'code'> = {
  png: 'image',
  svg: 'code',
  jpg: 'image'
}

interface WorkbenchDrawioPreviewProps {
  filePath: string
  content: string
  isActive: boolean
  workspacePath: string
  onScaleChange: (scale: number) => void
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

const EXPORT_FORMATS: Record<
  DrawioExportFormat,
  { extension: string; filterName: string }
> = {
  png: { extension: 'png', filterName: 'PNG 图片' },
  svg: { extension: 'svg', filterName: 'SVG 矢量图' },
  jpg: { extension: 'jpg', filterName: 'JPG 图片' }
}

function exportFileName(filePath: string, format: DrawioExportFormat): string {
  const base = (filePath.split('/').pop() || 'diagram').replace(/\.(drawio|dio)$/i, '')
  return `${base}.${EXPORT_FORMATS[format].extension}`
}

async function buildCompressedDrawioHash(xml: string): Promise<string> {
  const CompressionStreamCtor = (
    globalThis as unknown as {
      CompressionStream?: new (
        format: 'deflate-raw'
      ) => TransformStream<Uint8Array, Uint8Array>
    }
  ).CompressionStream
  if (!CompressionStreamCtor) throw new Error('当前环境不支持 deflate-raw 压缩')

  const source = new TextEncoder().encode(encodeURIComponent(xml))
  const compressed = new Uint8Array(
    await new Response(
      new Blob([source]).stream().pipeThrough(new CompressionStreamCtor('deflate-raw'))
    ).arrayBuffer()
  )

  let binary = ''
  const chunkSize = 0x8000
  for (let index = 0; index < compressed.length; index += chunkSize) {
    binary += String.fromCharCode(...compressed.subarray(index, index + chunkSize))
  }

  return encodeURIComponent(btoa(binary))
    .replace(/%2B/g, '+')
    .replace(/%2F/g, '/')
    .replace(/%3D/g, '=')
}

export function WorkbenchDrawioPreview({
  filePath,
  content,
  isActive,
  workspacePath,
  onScaleChange
}: WorkbenchDrawioPreviewProps): JSX.Element {
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const frameReadyRef = useRef(false)
  const pendingLoadRef = useRef<{ xml: string; name: string } | null>(null)
  const loadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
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
  const [exportOpen, setExportOpen] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'error' | 'info'; text: string } | null>(null)
  const exportRef = useRef<HTMLDivElement | null>(null)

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
    postToFrame({ type: 'drawio:load', xml: pending.xml, name: pending.name })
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

  useEffect(() => {
    const name = filePath.split('/').pop() || 'diagram'
    scheduleLoad(content, name)
    return () => {
      if (loadTimerRef.current) {
        clearTimeout(loadTimerRef.current)
        loadTimerRef.current = null
      }
    }
  }, [content, filePath, scheduleLoad])

  useEffect(() => {
    scaleRef.current = 1
    setScale(1)
    setPan({ x: 0, y: 0 })
    setIsDragging(false)
    setStatus('loading')
    setErrorMessage('')
    setExportOpen(false)
    setNotice(null)
    frameReadyRef.current = false
    pendingLoadRef.current = null
  }, [filePath, reloadKey])

  useEffect(() => {
    const handleMessage = (event: MessageEvent<FrameMessage>): void => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const data = event.data
      if (!data || typeof data.type !== 'string') return

      if (data.type === 'drawio:ready') {
        frameReadyRef.current = true
        flushLoad()
        return
      }
      if (data.type === 'drawio:loaded') {
        setStatus('ready')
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
  }, [applyScale, flushLoad])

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
  }, [applyScale, isActive])

  useEffect(() => {
    return () => {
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
      if (!frameReadyRef.current || !iframeRef.current?.contentWindow) {
        throw new Error('图表尚未就绪')
      }
      if (exportRequestRef.current) {
        throw new Error('已有导出任务进行中')
      }
      const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      setExporting(format)
      try {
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
    [filePath, postToFrame, workspacePath]
  )

  const handleExport = useCallback(
    async (format: DrawioExportFormat): Promise<void> => {
      setExportOpen(false)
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

  const openInWebEditor = useCallback(async (): Promise<void> => {
    setExportOpen(false)
    setNotice(null)

    try {
      const hash = await buildCompressedDrawioHash(content)
      const result = await window.api.openExternal(
        `https://app.diagrams.net/?splash=0#R${hash}`
      )
      if (result.success) return
    } catch (error) {
      console.error('[drawio] 压缩图表源码失败:', error)
    }

    try {
      await navigator.clipboard.writeText(content)
      setNotice({ kind: 'info', text: '图表源码已复制，请在网页编辑器中粘贴' })
    } catch (error) {
      console.error('[drawio] 复制图表源码失败:', error)
    }
    await window.api.openExternal('https://app.diagrams.net/')
  }, [content])

  useEffect(() => {
    if (!exportOpen) return
    const handlePointerDown = (event: MouseEvent): void => {
      if (exportRef.current?.contains(event.target as Node)) return
      setExportOpen(false)
    }
    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setExportOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [exportOpen])

  const frameSrc = useMemo(() => {
    const base = window.location.href.split('#')[0].split('?')[0]
    return new URL('./drawio/viewer.html', base).toString()
  }, [])

  if (status === 'error') {
    return (
      <PreviewFallbackState
        theme="light"
        icon={
          <div className="w-16 h-16 rounded-2xl bg-[#F08705]/10 flex items-center justify-center text-[#F08705] mb-4">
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
    'flex h-7 w-7 items-center justify-center rounded-lg text-white/85 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent'

  return (
    <div className="relative flex-1 h-full overflow-hidden bg-white">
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
          className="h-full w-full border-0 bg-white"
          style={{
            transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale})`,
            transformOrigin: 'center center',
            transition: isDragging ? 'none' : 'transform 120ms ease-out'
          }}
        />
      </div>
      {status === 'loading' && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-white/70">
          <div className="flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-label text-text-secondary shadow-sm">
            <AppIcon name="progress_activity" size={18} className="animate-spin" />
            <span>正在渲染图表</span>
          </div>
        </div>
      )}
      {exporting && (
        <div className="pointer-events-none absolute bottom-16 left-1/2 z-dropdown -translate-x-1/2 rounded-full bg-black/75 px-3 py-1.5 text-label text-white">
          正在导出 {exporting.toUpperCase()}
        </div>
      )}
      {notice && (
        <div
          role="status"
          className={`absolute bottom-16 left-1/2 z-dropdown flex -translate-x-1/2 items-center gap-2 rounded-lg px-3 py-1.5 text-label text-white shadow-lg ${
            notice.kind === 'error' ? 'bg-red-600/95' : 'bg-neutral-900/90'
          }`}
        >
          <AppIcon name={notice.kind === 'error' ? 'error' : 'info'} size={16} />
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="ml-1 rounded p-0.5 hover:bg-white/15"
            title="关闭"
            aria-label="关闭提示"
          >
            <AppIcon name="close" size={15} />
          </button>
        </div>
      )}
      <div
        data-drawio-toolbar="bottom"
        className="absolute bottom-4 left-1/2 z-dropdown flex -translate-x-1/2 items-center gap-0.5 rounded-xl border border-white/15 bg-neutral-900/90 px-2 py-1.5 text-white shadow-2xl"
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
          className="h-7 min-w-[46px] rounded-lg px-1.5 text-label font-medium tabular-nums text-white/90 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent"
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
        <div className="mx-1 h-4 w-[1px] bg-white/15" />
        <div ref={exportRef} className="relative">
          <button
            type="button"
            onClick={() => setExportOpen((open) => !open)}
            disabled={!ready || exporting !== null}
            className={toolBtnClass}
            title="导出图表"
            aria-label="导出图表"
            aria-haspopup="menu"
            aria-expanded={exportOpen}
          >
            <AppIcon name={exporting ? 'progress_activity' : 'download'} size={16} className={exporting ? 'animate-spin' : ''} />
          </button>
          {exportOpen && (
            <div
              role="menu"
              className="liquid-glass-menu absolute bottom-full right-0 z-dropdown mb-2 min-w-[132px] rounded-xl py-1.5 text-body text-text-primary"
            >
              {(Object.keys(EXPORT_FORMATS) as DrawioExportFormat[]).map((format) => (
                <button
                  key={format}
                  type="button"
                  role="menuitem"
                  onClick={() => void handleExport(format)}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <AppIcon
                    name={EXPORT_FORMAT_ICONS[format]}
                    size={16}
                    className="shrink-0 text-text-secondary"
                  />
                  {format.toUpperCase()}
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => void openInWebEditor()}
          className={toolBtnClass}
          title="在 draw.io 网页编辑器中打开"
          aria-label="在 draw.io 网页编辑器中打开"
        >
          <AppIcon name="edit_square" size={16} />
        </button>
      </div>
    </div>
  )
}
