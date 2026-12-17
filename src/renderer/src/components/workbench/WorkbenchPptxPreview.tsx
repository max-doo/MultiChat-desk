import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { OFFICE_PREVIEW_MAX_BYTES } from '../../../../shared/types/workbench'
import { useWorkbenchStore } from '../../store/workbenchStore'
import { formatFileSize } from '../../utils/formatBytes'
import { AppIcon } from '../icons/AppIcon'
import FileTypeIcon from './FileTypeIcon'
import WorkbenchSendToAiButton from './WorkbenchSendToAiButton'
import { useWorkbenchSelectionAi } from './useWorkbenchSelectionAi'
import {
  PreviewFallbackState,
  PreviewHeader,
  PreviewMetaPill,
  PreviewZoomControls
} from './WorkbenchPreviewChrome'
import WorkbenchPdfViewer from './WorkbenchPdfViewer'
import WorkbenchReaderThemePicker from './WorkbenchReaderThemePicker'
import { useAppearanceStore } from '../../store/appearanceStore'
import { resolveReaderTheme } from '../../../../shared/utils/readerTheme'
import { ReaderCanvasProvider } from './markdown/darkCanvasContext'
import { useOfficeScrollMemory } from '../../hooks/useOfficeScrollMemory'
import type {
  PptxParseResult,
  PptxShape,
  PptxWorkerRequest,
  PptxWorkerResponse
} from '../../workers/officePptx.worker'

/**
 * pptx 内容预览：jszip 解包 + XML 定向提取在 Worker 内完成，
 * 渲染侧只做 HTML 绝对定位排版。定位是"内容预览"——读清每张幻灯片的
 * 文字与配图、看懂结构；形状 geometry / 母版装饰 / 动画 / 图表不还原。
 *
 * 缩放：slide 按容器宽度等比缩放（transform scale），坐标换算集中在
 * EMU→px 的固定比例上，不随缩放逐元素重算。
 */

/** 1 inch = 914400 EMU；CSS 96dpi → 1px = 9525 EMU */
const EMU_PER_PX = 9525

/** slide 适配宽度时预留的边距（px），给滚动条与呼吸感 */
const SLIDE_FIT_PADDING = 16

type LoadState = 'loading' | 'ready' | 'error'
type ExportPhase = 'idle' | 'picking' | 'exporting'
type ExportNotice =
  | { kind: 'success'; fileName: string; outputPath: string }
  | { kind: 'error'; text: string }

type HiFiResult =
  | { requestKey: string; status: 'error' }
  | { requestKey: string; status: 'pdf'; pdfPath: string; size: number; ready: boolean }

interface SlideMetrics {
  widthPx: number
  heightPx: number
  scale: number
  scaledHeight: number
}

export default function WorkbenchPptxPreview(): JSX.Element {
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFileSize = useWorkbenchStore((s) => s.activeFileSize)
  const activeFileOversized = useWorkbenchStore((s) => s.activeFileOversized)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const revealFile = useWorkbenchStore((s) => s.revealFile)
  const pptxBackgroundTheme = useWorkbenchStore((s) => s.pptxBackgroundTheme)
  const appTheme = useAppearanceStore((s) => s.resolvedTheme)
  const readerTheme = resolveReaderTheme(pptxBackgroundTheme, appTheme)
  const isReaderDark = readerTheme.mode === 'dark'
  const setPptxBackgroundTheme = useWorkbenchStore((s) => s.setPptxBackgroundTheme)
  const loadFileTree = useWorkbenchStore((s) => s.loadFileTree)

  const contentRef = useRef<HTMLDivElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useRef(true)
  const currentDocKeyRef = useRef('')
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const selection = useWorkbenchSelectionAi({ containerRef: contentRef })

  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [loadError, setLoadError] = useState('')
  const [parsed, setParsed] = useState<PptxParseResult | null>(null)
  const [mediaUrls, setMediaUrls] = useState<string[]>([])
  const [reloadKey, setReloadKey] = useState(0)
  const [viewportWidth, setViewportWidth] = useState(0)
  const [hiFiResult, setHiFiResult] = useState<HiFiResult | null>(null)
  const [zoom, setZoom] = useState(1)
  const [exportPhase, setExportPhase] = useState<ExportPhase>('idle')
  const [exportNotice, setExportNotice] = useState<ExportNotice | null>(null)

  // Office 离屏卸载滚动记忆（7.1）：非 activeTab 卸载重型 DOM 仅留路径与滚动位置
  useOfficeScrollMemory(activeFilePath ?? null, viewportRef, loadState === 'ready')

  const ZOOM_MIN = 0.3
  const ZOOM_MAX = 3
  const ZOOM_STEP = 0.1
  const zoomStep = useCallback((direction: -1 | 1) => {
    setZoom((current) =>
      Math.min(
        ZOOM_MAX,
        Math.max(ZOOM_MIN, Math.round((current + direction * ZOOM_STEP) * 10) / 10)
      )
    )
  }, [])

  const oversized =
    activeFileOversized || (typeof activeFileSize === 'number' && activeFileSize > OFFICE_PREVIEW_MAX_BYTES)

  const hiFiRequestKey = JSON.stringify([workspacePath, activeFilePath, reloadKey])
  const currentHiFiResult = hiFiResult?.requestKey === hiFiRequestKey ? hiFiResult : null
  const hiFi = currentHiFiResult?.status === 'pdf' ? currentHiFiResult : null
  const hiFiPdfPath = hiFi?.pdfPath
  const hiFiFailed = currentHiFiResult?.status === 'error'

  const formattedSize = useMemo(() => formatFileSize(activeFileSize), [activeFileSize])

  const pptxNode = useMemo(
    () => ({
      id: activeFilePath || 'preview.pptx',
      name: activeFilePath?.split(/[/\\]/).pop() || 'preview.pptx',
      path: activeFilePath || 'preview.pptx',
      fullPath: activeFilePath || 'preview.pptx',
      isDirectory: false,
      extension: '.pptx'
    }),
    [activeFilePath]
  )

  // 视口宽度跟踪：slide 按可用宽度等比缩放
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0
      setViewportWidth(width)
    })
    observer.observe(viewport)
    setViewportWidth(viewport.clientWidth)
    return () => observer.disconnect()
  }, [loadState])

  useEffect(() => {
    if (!workspacePath || !activeFilePath || oversized) return
    let cancelled = false
    const blobUrls: string[] = []
    // 一份文件只需一次解析，结果回传后即可 terminate；
    // terminate 不会吞掉已 post 出来的消息（消息先入主线程事件队列）。
    let worker: Worker | null = null

    setLoadState('loading')
    setLoadError('')
    setParsed(null)
    setMediaUrls([])

    const run = async (): Promise<void> => {
      const result = await window.api.workbench.readOfficeBytes(workspacePath, activeFilePath)
      if (cancelled) return
      if (!result.success || !result.data) {
        throw new Error(result.error || '读取演示文稿失败')
      }

      worker = new Worker(new URL('../../workers/officePptx.worker.ts', import.meta.url), {
        type: 'module'
      })

      const byteSrc = result.data.bytes
      const buffer = byteSrc.buffer.slice(
        byteSrc.byteOffset,
        byteSrc.byteOffset + byteSrc.byteLength
      ) as ArrayBuffer

      const parseResult = await new Promise<PptxParseResult>((resolve, reject) => {
        const currentWorker = worker
        if (!currentWorker) {
          reject(new Error('解析线程创建失败'))
          return
        }
        const seq = 1
        currentWorker.onmessage = (event: MessageEvent<PptxWorkerResponse>) => {
          if (event.data.seq !== seq) return
          if (event.data.ok) resolve(event.data.result)
          else reject(new Error(event.data.error || '解析演示文稿失败'))
        }
        currentWorker.onerror = () => reject(new Error('解析线程异常终止'))
        const request: PptxWorkerRequest = { seq, type: 'parse', buffer }
        currentWorker.postMessage(request, [buffer])
      })
      if (cancelled) return

      const urls = parseResult.media.map((entry) =>
        URL.createObjectURL(new Blob([entry.bytes], { type: entry.mime }))
      )
      blobUrls.push(...urls)
      if (cancelled) return
      setMediaUrls(urls)
      setParsed(parseResult)
      setLoadState('ready')
    }

    run().catch((error: unknown) => {
      if (cancelled) return
      setLoadError(error instanceof Error ? error.message : String(error))
      setLoadState('error')
    })

    return () => {
      cancelled = true
      worker?.terminate()
      // blob URL 随组件销毁/切文件统一回收（docx 预览同款回收约定）
      for (const url of blobUrls) URL.revokeObjectURL(url)
    }
  }, [workspacePath, activeFilePath, oversized, reloadKey])

  // 高保真链路：后台调用本机 Office/WPS/LibreOffice 转 PDF，完成后热切换。
  // 转换与内容预览并行。超限文件没有内容预览，需等待高保真链路给出结果。
  useEffect(() => {
    if (!workspacePath || !activeFilePath) return
    let cancelled = false
    setHiFiResult(null)

    const fail = (reason: unknown): void => {
      if (cancelled) return
      console.warn('[PptxPreview] 高保真转换不可用:', reason)
      setHiFiResult({ requestKey: hiFiRequestKey, status: 'error' })
    }

    window.api.workbench
      .convertPptx(workspacePath, activeFilePath)
      .then((result) => {
        if (cancelled) return
        if (result.success && result.data && result.data.size > 0) {
          setHiFiResult({
            requestKey: hiFiRequestKey,
            status: 'pdf',
            pdfPath: result.data.pdfPath,
            size: result.data.size,
            ready: false
          })
        } else {
          fail(result.error || '转换产物不可用')
        }
      })
      .catch(fail)

    return () => {
      cancelled = true
    }
  }, [workspacePath, activeFilePath, hiFiRequestKey])

  const readHiFiRange = useCallback(
    (start: number, end: number) => {
      if (!hiFiPdfPath) {
        return Promise.resolve({ success: false as const, error: '转换产物不可用' })
      }
      return window.api.workbench.readPptxPdfRange(hiFiPdfPath, start, end)
    },
    [hiFiPdfPath]
  )

  const handleHiFiLoadState = useCallback(
    (state: LoadState, message?: string) => {
      if (state === 'loading') return
      if (state === 'error') console.warn('[PptxPreview] 高保真渲染失败:', message)
      setHiFiResult((current) => {
        if (current?.requestKey !== hiFiRequestKey || current.status !== 'pdf') return current
        return state === 'error'
          ? { requestKey: hiFiRequestKey, status: 'error' }
          : { ...current, ready: true }
      })
    },
    [hiFiRequestKey]
  )

  const clearNoticeTimer = useCallback(() => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
  }, [])

  const scheduleAutoDismiss = useCallback(() => {
    clearNoticeTimer()
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null
      if (mountedRef.current) setExportNotice(null)
    }, 6000)
  }, [clearNoticeTimer])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearNoticeTimer()
    }
  }, [clearNoticeTimer])

  useEffect(() => {
    currentDocKeyRef.current = `${workspacePath ?? ''}::${activeFilePath ?? ''}`
    clearNoticeTimer()
    setExportPhase('idle')
    setExportNotice(null)
  }, [workspacePath, activeFilePath, clearNoticeTimer])

  const handleExportPdf = useCallback(async () => {
    if (!workspacePath || !activeFilePath || exportPhase !== 'idle') return
    const docKey = `${workspacePath}::${activeFilePath}`
    clearNoticeTimer()
    setExportNotice(null)
    setExportPhase('picking')

    try {
      const pickResult = await window.api.workbench.pickPptxPdfExportPath(workspacePath, activeFilePath)
      if (!mountedRef.current || currentDocKeyRef.current !== docKey) return
      if (!pickResult.success || !pickResult.data) {
        throw new Error(pickResult.error || '打开保存对话框失败')
      }
      if (pickResult.data.canceled) {
        setExportPhase('idle')
        return
      }

      const targetPath = pickResult.data.filePath
      setExportPhase('exporting')

      const exportResult = await window.api.workbench.exportPptxPdf(
        workspacePath,
        activeFilePath,
        targetPath
      )
      if (!mountedRef.current) return
      if (!exportResult.success || !exportResult.data) {
        throw new Error(exportResult.error || '导出 PDF 失败')
      }

      if (exportResult.data.inWorkspace) {
        void loadFileTree({ skipGitStatus: false })
      }
      if (currentDocKeyRef.current !== docKey) return

      const fileName = exportResult.data.outputPath.split(/[/\\]/).pop() || 'document.pdf'
      setExportPhase('idle')
      setExportNotice({
        kind: 'success',
        fileName,
        outputPath: exportResult.data.outputPath
      })
      scheduleAutoDismiss()
    } catch (error: unknown) {
      if (!mountedRef.current || currentDocKeyRef.current !== docKey) return
      setExportPhase('idle')
      setExportNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : String(error)
      })
    }
  }, [activeFilePath, clearNoticeTimer, exportPhase, loadFileTree, scheduleAutoDismiss, workspacePath])

  const emuToPx = useCallback((emu: number): number => emu / EMU_PER_PX, [])

  const slideMetrics = useMemo((): SlideMetrics | null => {
    if (!parsed) return null
    const widthPx = emuToPx(parsed.slideWidthEmu)
    const heightPx = emuToPx(parsed.slideHeightEmu)
    const available = Math.max(120, viewportWidth - SLIDE_FIT_PADDING)
    const scale = available / widthPx
    return { widthPx, heightPx, scale, scaledHeight: heightPx * scale }
  }, [parsed, viewportWidth, emuToPx])

  const renderShape = (shape: PptxShape, key: number): JSX.Element | null => {
    const baseStyle: React.CSSProperties = {
      position: 'absolute',
      left: emuToPx(shape.x),
      top: emuToPx(shape.y),
      width: emuToPx(shape.cx),
      height: emuToPx(shape.cy)
    }
    if (shape.type === 'text') {
      return (
        <div key={key} style={{ ...baseStyle, overflow: 'hidden' }}>
          {shape.paragraphs.map((para, paraIdx) => (
            <div
              key={paraIdx}
              style={{
                textAlign: para.align,
                whiteSpace: 'pre-line',
                lineHeight: 1.3,
                minHeight: '1em',
                // OOXML 默认缩进 457200 EMU/级 ≈ 48px（未缩放坐标系内）
                paddingLeft: para.indentLevel ? para.indentLevel * 48 : 0
              }}
            >
              {para.runs.map((run, runIdx) => (
                <span
                  key={runIdx}
                  style={{
                    fontSize: `${((run.fontSizePt ?? 18) * 96) / 72}px`,
                    fontWeight: run.bold ? 700 : undefined,
                    color: run.color ?? '#1f1f1f'
                  }}
                >
                  {run.text}
                </span>
              ))}
            </div>
          ))}
        </div>
      )
    }
    if (shape.type === 'image') {
      const url = mediaUrls[shape.mediaIndex]
      if (!url) return null
      return (
        <img
          key={key}
          src={url}
          alt=""
          draggable={false}
          style={{ ...baseStyle, objectFit: 'fill' }}
        />
      )
    }
    // 表格按文本块定位呈现：细边框 + 紧凑 padding，服务"读数据"而非还原版式
    return (
      <div key={key} style={{ ...baseStyle, overflow: 'hidden' }}>
        <table
          style={{
            width: '100%',
            borderCollapse: 'collapse',
            fontSize: '13px',
            color: '#1f1f1f',
            tableLayout: 'fixed'
          }}
        >
          <tbody>
            {shape.rows.map((row, rowIdx) => (
              <tr key={rowIdx}>
                {row.map((cell, cellIdx) => (
                  <td
                    key={cellIdx}
                    style={{
                      border: '1px solid rgba(38, 38, 38, 0.25)',
                      padding: '3px 8px',
                      whiteSpace: 'pre-line',
                      verticalAlign: 'top'
                    }}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  return (
    <ReaderCanvasProvider theme={readerTheme}>
    <div className={`reader-canvas-surface flex-1 h-full flex flex-col overflow-hidden ${isReaderDark ? 'bg-[#1E1E1E]' : ''}`} data-reader-scope="" data-reader-theme={readerTheme.mode} data-reader-canvas={readerTheme.surface}>
      <PreviewHeader
        theme={isReaderDark ? 'dark' : 'light'}
        left={
          <>
            <FileTypeIcon node={pptxNode} className="w-[19px] h-[19px]" />
            <span className="font-medium text-text-primary truncate" title={activeFilePath || ''}>
              {activeFilePath}
            </span>
          </>
        }
        right={
          <>
            {hiFi && (
              <>
                <PreviewZoomControls
                  theme={isReaderDark ? 'dark' : 'light'}
                  zoom={zoom}
                  minZoom={ZOOM_MIN}
                  maxZoom={ZOOM_MAX}
                  onZoomOut={() => zoomStep(-1)}
                  onZoomIn={() => zoomStep(1)}
                  onReset={() => setZoom(1)}
                />
                <WorkbenchReaderThemePicker
                  value={pptxBackgroundTheme}
                  onChange={setPptxBackgroundTheme}
                />
                <div className="h-5 w-px mx-0.5 bg-black/10 reader-dark:bg-white/10" />
              </>
            )}
            <button
              type="button"
              onClick={() => void handleExportPdf()}
              disabled={!workspacePath || !activeFilePath || exportPhase !== 'idle'}
              className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-black/5 reader-dark:hover:bg-white/10 hover:text-text-primary transition-colors disabled:opacity-40 disabled:hover:bg-transparent"
              title="导出为 PDF"
              aria-label="导出为 PDF"
            >
              <AppIcon
                name={exportPhase === 'exporting' ? 'progress_activity' : 'picture_as_pdf'}
                size={19}
                className={exportPhase === 'exporting' ? 'animate-spin' : ''}
              />
            </button>
            <button
              type="button"
              onClick={() => setReloadKey((k) => k + 1)}
              className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-black/5 reader-dark:hover:bg-white/10 hover:text-text-primary transition-colors"
              title="刷新文档渲染"
            >
              <AppIcon name="refresh" size={19} />
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeFilePath) void openInSystem(activeFilePath)
              }}
              className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-black/5 reader-dark:hover:bg-white/10 hover:text-text-primary transition-colors"
              title="使用系统默认程序打开"
            >
              <AppIcon name="open_in_new" size={19} />
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeFilePath) void revealFile(activeFilePath)
              }}
              className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-black/5 reader-dark:hover:bg-white/10 hover:text-text-primary transition-colors"
              title="在系统资源管理器中定位"
            >
              <AppIcon name="folder_open" size={19} />
            </button>
          </>
        }
      />

      <div className="flex-1 w-full h-full relative overflow-hidden">
        {hiFi ? (
          <div className="reader-canvas-surface w-full h-full">
            <WorkbenchPdfViewer
              workspacePath={workspacePath ?? ''}
              relativePath={activeFilePath ?? ''}
              fileSize={hiFi.size}
              reloadKey={reloadKey}
              zoom={zoom}
              backgroundTheme={readerTheme.surface === 'paper' ? 'light' : readerTheme.surface}
              onZoomStep={zoomStep}
              onLoadState={handleHiFiLoadState}
              readRange={readHiFiRange}
              invertContent={false}
            />
          </div>
        ) : oversized ? (
          hiFiFailed && (
            <PreviewFallbackState
              theme={isReaderDark ? 'dark' : 'light'}
              icon={
                <div className="w-16 h-16 rounded-2xl bg-amber-500/10 flex items-center justify-center text-amber-500 mb-4">
                  <FileTypeIcon node={pptxNode} className="w-[30px] h-[30px]" />
                </div>
              }
              title="无法生成预览"
              actionLabel="在本地打开"
              onAction={() => {
                if (activeFilePath) void openInSystem(activeFilePath)
              }}
            />
          )
        ) : loadState === 'error' ? (
          <PreviewFallbackState
            theme={isReaderDark ? 'dark' : 'light'}
            icon={<AppIcon name="error" size={24} className="text-rose-400 mb-2" />}
            title="未能渲染这份演示文稿"
            description={loadError || '文件已损坏或格式不受支持'}
            actionLabel="在本地打开"
            onAction={() => {
              if (activeFilePath) void openInSystem(activeFilePath)
            }}
          />
        ) : (
          <div ref={viewportRef} className="w-full h-full overflow-auto py-6 px-6">
            {parsed && slideMetrics && (
              <div
                ref={contentRef}
                className="select-text mx-auto"
                style={{ width: slideMetrics.widthPx * slideMetrics.scale }}
                data-workbench-editor="true"
                onMouseUp={selection.onMouseUp}
                onContextMenu={selection.onContextMenu}
              >
                {parsed.slides.map((slide, slideIdx) => (
                  <div key={slideIdx} className="mb-5 last:mb-0">
                    <div
                      className="relative bg-white shadow-[0_1px_3px_rgba(38, 38, 38,0.12),0_10px_28px_-16px_rgba(38, 38, 38,0.35)] overflow-hidden"
                      style={{ height: slideMetrics.scaledHeight }}
                    >
                      <div
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: 0,
                          width: slideMetrics.widthPx,
                          height: slideMetrics.heightPx,
                          transform: `scale(${slideMetrics.scale})`,
                          transformOrigin: 'top left'
                        }}
                      >
                        {slide.shapes.map((shape, shapeIdx) => renderShape(shape, shapeIdx))}
                      </div>
                    </div>
                    <div className="mt-1 pr-1 text-right text-caption text-text-secondary/50 select-none tabular-nums">
                      {slideIdx + 1} / {parsed.slides.length}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {(oversized ? !hiFiFailed && !hiFi?.ready : !hiFi && loadState === 'loading') && (
          <div
            role="status"
            className="absolute inset-0 flex items-center justify-center text-text-secondary text-body bg-slate-100/80 reader-dark:bg-gray-900/80"
          >
            <AppIcon name="refresh" size={19} className="animate-spin mr-2" />
            正在加载预览…
          </div>
        )}

        {selection.overlay}

        {exportPhase === 'exporting' && (
          <div
            role="status"
            className="pointer-events-none absolute bottom-14 left-1/2 z-popover -translate-x-1/2 flex items-center gap-2 rounded-full bg-neutral-900/90 px-3.5 py-1.5 text-label text-white shadow-lg"
          >
            <AppIcon name="progress_activity" size={16} className="animate-spin shrink-0" />
            <span className="whitespace-nowrap">正在导出 PDF…</span>
          </div>
        )}

        {exportNotice && exportPhase !== 'exporting' && (
          exportNotice.kind === 'success' ? (
            <div
              role="status"
              onMouseEnter={clearNoticeTimer}
              onMouseLeave={scheduleAutoDismiss}
              className="absolute bottom-14 left-1/2 z-popover -translate-x-1/2 flex items-center gap-2 rounded-xl bg-neutral-900/90 px-3 py-2 text-label text-white shadow-lg max-w-[90%]"
            >
              <AppIcon name="check_circle" size={16} className="text-emerald-400 shrink-0" />
              <span className="truncate max-w-[220px]" title={exportNotice.outputPath}>
                已导出 {exportNotice.fileName}
              </span>
              <button
                type="button"
                onClick={() => {
                  void window.api.workbench.revealExportedPptxPdf(exportNotice.outputPath)
                }}
                className="shrink-0 rounded-md bg-white/15 px-2 py-0.5 text-caption font-medium text-white hover:bg-white/25 transition-colors"
              >
                在文件夹中显示
              </button>
              <button
                type="button"
                onClick={() => {
                  clearNoticeTimer()
                  setExportNotice(null)
                }}
                className="shrink-0 rounded p-0.5 text-white/70 hover:bg-white/15 hover:text-white transition-colors"
                title="关闭"
                aria-label="关闭提示"
              >
                <AppIcon name="close" size={14} />
              </button>
            </div>
          ) : (
            <div
              role="status"
              className="absolute bottom-14 left-1/2 z-popover -translate-x-1/2 flex items-center gap-2 rounded-xl bg-red-600/95 px-3 py-2 text-label text-white shadow-lg max-w-[90%]"
            >
              <AppIcon name="error" size={16} className="shrink-0" />
              <span className="line-clamp-2">导出失败：{exportNotice.text}</span>
              <button
                type="button"
                onClick={() => setExportNotice(null)}
                className="shrink-0 rounded p-0.5 text-white/80 hover:bg-white/15 hover:text-white transition-colors"
                title="关闭"
                aria-label="关闭提示"
              >
                <AppIcon name="close" size={14} />
              </button>
            </div>
          )
        )}

        <div className="absolute bottom-3 right-3 z-dropdown flex items-center gap-2">
          <WorkbenchSendToAiButton />
          {formattedSize && (
            <PreviewMetaPill title={`大小 ${formattedSize}`}>
              <span className="whitespace-nowrap">{formattedSize}</span>
            </PreviewMetaPill>
          )}
        </div>
      </div>
    </div>
    </ReaderCanvasProvider>
  )
}
