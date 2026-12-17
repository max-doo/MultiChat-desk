/**
 * .xlsx 文档容器：预览/编辑双 tab + 可编辑网格 + 保存链 + 离开守卫 + 冲突裁决。
 *
 * 架构（docs/workbench/workbench-xlsx-editing-impl.md）：
 * - 编辑真值在 officeXlsx.worker：原始字节、类型化基线、编辑收集、patch 装配与验证链；
 * - officeedit:open/write/close 主进程纯字节 IO + mtime 冲突检测 + 备份 + 原子写（与 docx 同链）；
 * - 预览即只读态：同一数据模型同一网格，编辑能力随 tab 开关，sheet 切换不丢编辑；
 * - 空编辑短路在 worker 内（noop），mtime 不变不触发 watcher；
 * - 离开守卫复用 HtmlEditLeaveDialog 三态语义；冲突为二进制简化裁决。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { OFFICE_PREVIEW_MAX_BYTES } from '../../../../shared/types/workbench'
import { useWorkbenchStore } from '../../store/workbenchStore'
import { useWorkbenchPaneStoreApi } from '../../store/workbenchPaneContext'
import type { HtmlEditLeaveDecision } from '../../store/workbenchStore'
import { formatFileSize } from '../../utils/formatBytes'
import type {
  OfficeXlsxWorkerRequest,
  OfficeXlsxWorkerResponse,
  XlsxMergeRange,
  XlsxStructurePerms,
  XlsxTypedCellMeta,
  XlsxStyleDelta
} from '../../workers/officeXlsx.worker'
import type { StructuralOp } from '../../../../main/vendor/genoffice/xlsx-gateway/src/gateway/xlsx-structure'
import { AppIcon } from '../icons/AppIcon'
import FileTypeIcon from './FileTypeIcon'
import Modal from '../ui/Modal'
import WorkbenchDataTable, {
  type GridSelectionInfo,
  type WorkbenchDataTableHandle
} from './WorkbenchDataTable'
import WorkbenchXlsxToolbar from './WorkbenchXlsxToolbar'
import WorkbenchXlsxFormulaBar from './WorkbenchXlsxFormulaBar'
import WorkbenchSendToAiButton from './WorkbenchSendToAiButton'
import WorkbenchHtmlEditLeaveDialog from './WorkbenchHtmlEditLeaveDialog'
import { PreviewFallbackState, PreviewHeader, PreviewMetaPill } from './WorkbenchPreviewChrome'
import { useAppearanceStore } from '../../store/appearanceStore'
import { resolveReaderTheme } from '../../../../shared/utils/readerTheme'
import {
  ReaderCanvasProvider,
  readerScopeAttributes
} from './markdown/darkCanvasContext'

type ViewMode = 'preview' | 'edit'

interface SheetData {
  rows: string[][]
  merges: XlsxMergeRange[]
  colCount: number
}

interface OpenedFile {
  bytes: Uint8Array
  mtime: number
  hash: string
  fileName: string
  encrypted: boolean
}

function formatMtime(mtime: number): string {
  const date = new Date(mtime)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

/** worker 请求管理：seq 回显 + 回调表；terminate/onerror 统一拒绝悬挂请求。 */
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never

class XlsxEditWorkerClient {
  private worker: Worker
  private seq = 0
  private callbacks = new Map<number, (response: OfficeXlsxWorkerResponse) => void>()

  constructor() {
    this.worker = new Worker(new URL('../../workers/officeXlsx.worker.ts', import.meta.url), {
      type: 'module'
    })
    this.worker.onmessage = (event: MessageEvent<OfficeXlsxWorkerResponse>) => {
      const callback = this.callbacks.get(event.data.seq)
      if (callback) {
        this.callbacks.delete(event.data.seq)
        callback(event.data)
      }
    }
    this.worker.onerror = () => {
      this.rejectAll(new Error('表格解析线程异常终止'))
    }
  }

  private rejectAll(error: Error): void {
    const callbacks = Array.from(this.callbacks.values())
    this.callbacks.clear()
    for (const callback of callbacks) {
      callback({ seq: -1, type: 'parseSheet', ok: false, sheetIndex: -1, error: error.message })
    }
  }

  private post(message: OfficeXlsxWorkerRequest, transfer?: Transferable[]): Promise<OfficeXlsxWorkerResponse> {
    return new Promise((resolve) => {
      this.callbacks.set(message.seq, resolve)
      this.worker.postMessage(message, transfer ?? [])
    })
  }

  private next(message: DistributiveOmit<OfficeXlsxWorkerRequest, 'seq'>, transfer?: Transferable[]): Promise<OfficeXlsxWorkerResponse> {
    this.seq += 1
    return this.post({ ...message, seq: this.seq } as OfficeXlsxWorkerRequest, transfer)
  }

  init(buffer: ArrayBuffer): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'init', buffer }, [buffer])
  }

  parseSheet(sheetIndex: number): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'parseSheet', sheetIndex })
  }

  probeEdit(): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'probeEdit' })
  }

  typedSheet(sheetIndex: number): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'typedSheet', sheetIndex })
  }

  applyEdit(sheetIndex: number, r: number, c: number, text: string): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'applyEdit', sheetIndex, r, c, text })
  }

  applyStructural(sheetIndex: number, ops: StructuralOp[]): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'applyStructural', sheetIndex, ops })
  }

  applyBatchEdits(
    sheetIndex: number,
    edits: { r: number; c: number; text: string }[]
  ): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'applyBatchEdits', sheetIndex, edits })
  }

  sheetStructure(sheetIndex: number): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'sheetStructure', sheetIndex })
  }

  applyStyle(
    sheetIndex: number,
    range: { startRow: number; endRow: number; startColumn: number; endColumn: number },
    style: XlsxStyleDelta
  ): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'applyStyle', sheetIndex, range, style })
  }

  undo(): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'undo' })
  }

  redo(): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'redo' })
  }

  editCount(): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'editCount' })
  }

  discardEdits(): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'discardEdits' })
  }

  save(): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'save' })
  }

  rebase(buffer: ArrayBuffer): Promise<OfficeXlsxWorkerResponse> {
    return this.next({ type: 'rebase', buffer }, [buffer])
  }

  terminate(): void {
    this.worker.terminate()
    this.rejectAll(new Error('表格解析线程已关闭'))
  }
}

interface WorkbenchXlsxDocumentProps {
  isActive: boolean
}

export default function WorkbenchXlsxDocument(props: WorkbenchXlsxDocumentProps): JSX.Element {
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const activeFileSize = useWorkbenchStore((s) => s.activeFileSize)
  const activeFileOversized = useWorkbenchStore((s) => s.activeFileOversized)
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)
  const markdownBackgroundTheme = useWorkbenchStore((s) => s.markdownBackgroundTheme)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const revealFile = useWorkbenchStore((s) => s.revealFile)
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const appTheme = useAppearanceStore((s) => s.resolvedTheme)
  const readerTheme = resolveReaderTheme(markdownBackgroundTheme, appTheme)

  const [viewMode, setViewMode] = useState<ViewMode>('preview')
  const previewing = viewMode === 'preview'
  const scopedReaderTheme = previewing ? readerTheme : null
  const [opened, setOpened] = useState<OpenedFile | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [sheetNames, setSheetNames] = useState<string[]>([])
  const [activeSheet, setActiveSheet] = useState(0)
  const [sheetData, setSheetData] = useState<SheetData | null>(null)
  const [cellMeta, setCellMeta] = useState<Record<string, XlsxTypedCellMeta>>({})
  const [structurePerms, setStructurePerms] = useState<XlsxStructurePerms | null>(null)
  const [rowHeights, setRowHeights] = useState<Record<string, number>>({})
  const [colWidths, setColWidths] = useState<Record<string, number>>({})
  const [probe, setProbe] = useState<{ editable: boolean; workbookLocked: boolean } | null>(null)
  const [editCount, setEditCount] = useState(0)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [conflict, setConflict] = useState<{ diskMtime: number; diskSize: number; baseMtime: number } | null>(null)
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false)
  const [leaveBusy, setLeaveBusy] = useState(false)
  const [remountSerial, setRemountSerial] = useState(0)
  // 结构操作/批量写入后的重取触发器（epoch 重建后行列坐标整体失效，必须全量重取）
  const [refreshSerial, setRefreshSerial] = useState(0)
  // 撤销/重做按钮态（worker 最近响应驱动；初始无历史）
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  // 撤销/重做后的选区复位键（并入 DataTable resetKey——恢复后坐标系可能本质不同）
  const [gridResetSerial, setGridResetSerial] = useState(0)
  // 批量写入结果计数反馈（瞬时 pill，自动消隐）
  const [batchNotice, setBatchNotice] = useState<string | null>(null)
  const batchNoticeTimerRef = useRef<number | null>(null)
  // 工具栏：网格命令式句柄 + 选区合并态快照（DataTable 上报，浅比较避免渲染回声）
  const gridRef = useRef<WorkbenchDataTableHandle | null>(null)
  const [gridSelection, setGridSelection] = useState<GridSelectionInfo | null>(null)
  const gridSelectionRef = useRef<GridSelectionInfo | null>(null)

  const clientRef = useRef<XlsxEditWorkerClient | null>(null)
  const generationRef = useRef(0)
  const editCountRef = useRef(0)
  const mtimeRef = useRef(0)
  const reopenSerialRef = useRef(0)
  const leaveRequestRef = useRef<{
    promise: Promise<HtmlEditLeaveDecision>
    resolve: (decision: HtmlEditLeaveDecision) => void
  } | null>(null)

  const oversized =
    activeFileOversized || (typeof activeFileSize === 'number' && activeFileSize > OFFICE_PREVIEW_MAX_BYTES)
  const formattedSize = useMemo(() => formatFileSize(activeFileSize), [activeFileSize])
  const fileExt = useMemo(() => {
    if (!activeFilePath) return ''
    const idx = activeFilePath.lastIndexOf('.')
    return idx !== -1 ? activeFilePath.slice(idx).toLowerCase() : ''
  }, [activeFilePath])
  const fileNode = useMemo(
    () => ({
      id: activeFilePath || 'preview.xlsx',
      name: activeFilePath?.split(/[/\\]/).pop() || 'preview.xlsx',
      path: activeFilePath || 'preview.xlsx',
      fullPath: activeFilePath || 'preview.xlsx',
      isDirectory: false,
      extension: fileExt
    }),
    [activeFilePath, fileExt]
  )

  // —— 打开链路：officeedit:open 取字节+mtime 基线（含加密探测），worker init + probe ——
  useEffect(() => {
    if (!workspacePath || !activeFilePath || oversized) return
    let cancelled = false
    const generation = generationRef.current + 1
    generationRef.current = generation
    const serial = ++reopenSerialRef.current
    setOpened(null)
    setLoadFailed(false)
    setLoadError('')
    setSheetNames([])
    setActiveSheet(0)
    setSheetData(null)
    setCellMeta({})
    setStructurePerms(null)
    setRowHeights({})
    setColWidths({})
    setProbe(null)
    setEditCount(0)
    editCountRef.current = 0
    setSaveState('idle')
    setCanUndo(false)
    setCanRedo(false)
    setGridResetSerial(0)

    const client = new XlsxEditWorkerClient()
    clientRef.current = client

    void (async () => {
      try {
        const result = await window.api.officeEditOpen(workspacePath, activeFilePath)
        if (cancelled) return
        if (!result.success || !result.data) {
          throw new Error(result.error || '读取表格文件失败')
        }
        const file: OpenedFile = {
          bytes: result.data.bytes,
          mtime: result.data.mtime,
          hash: result.data.hash,
          fileName: result.data.fileName,
          encrypted: result.data.encrypted === true
        }
        mtimeRef.current = file.mtime
        if (file.encrypted) {
          setOpened(file)
          return
        }
        // transferable 进 worker：视图精确切片（共享池视图带错字节的既有教训）
        const bytes = file.bytes
        const buffer =
          bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
            ? (bytes.buffer as ArrayBuffer)
            : (bytes.slice().buffer as ArrayBuffer)
        const initResponse = await client.init(buffer)
        if (cancelled || serial !== reopenSerialRef.current) return
        if (initResponse.type !== 'init' || !initResponse.ok) {
          throw new Error(initResponse.type === 'init' && !initResponse.ok ? initResponse.error : '表格文件解析失败')
        }
        if (initResponse.sheetNames.length === 0) {
          throw new Error('表格内没有工作表')
        }
        const probeResponse = await client.probeEdit()
        if (cancelled || serial !== reopenSerialRef.current) return
        if (probeResponse.type === 'probeEdit' && probeResponse.ok) {
          setProbe({ editable: probeResponse.editable, workbookLocked: probeResponse.workbookLocked })
        }
        setOpened(file)
        setSheetNames(initResponse.sheetNames)
      } catch (err) {
        if (cancelled) return
        setLoadError(err instanceof Error ? err.message : String(err))
        setLoadFailed(true)
      }
    })()

    return () => {
      cancelled = true
      client.terminate()
      if (clientRef.current === client) clientRef.current = null
    }
  }, [workspacePath, activeFilePath, remountSerial, oversized])

  // —— sheet 数据 + 类型化元数据（切 sheet 惰性；编辑在 worker 内全局，切换不丢） ——
  useEffect(() => {
    if (!opened || opened.encrypted || sheetNames.length === 0) return
    const client = clientRef.current
    if (!client) return
    let cancelled = false
    const generation = generationRef.current

    void (async () => {
      const [parseResponse, typedResponse, structureResponse] = await Promise.all([
        client.parseSheet(activeSheet),
        client.typedSheet(activeSheet),
        client.sheetStructure(activeSheet)
      ])
      if (cancelled || generation !== generationRef.current) return
      if (parseResponse.type === 'parseSheet' && parseResponse.ok) {
        setSheetData({ rows: parseResponse.rows, merges: parseResponse.merges, colCount: parseResponse.colCount })
      }
      if (typedResponse.type === 'typedSheet' && typedResponse.ok) {
        setCellMeta(typedResponse.cells)
        setStructurePerms(typedResponse.structurePerms)
      }
      if (structureResponse.type === 'sheetStructure' && structureResponse.ok) {
        setRowHeights(structureResponse.rowHeights)
        setColWidths(structureResponse.colWidths)
      }
    })()

    return () => {
      cancelled = true
    }
    // refreshSerial：结构操作/批量写入后 epoch 重建，行列坐标整体失效必须全量重取
  }, [opened, sheetNames, activeSheet, refreshSerial])

  // —— 会话清理 ——
  useEffect(() => {
    return () => {
      if (workspacePath && activeFilePath) {
        void window.api.officeEditClose(workspacePath, activeFilePath)
      }
    }
  }, [workspacePath, activeFilePath])

  // —— 脏状态回流 ——
  const reportEditCount = useCallback(
    (count: number) => {
      editCountRef.current = count
      setEditCount(count)
      const store = wbStoreApi.getState()
      if (count > 0) store.markActiveFileDirty()
      else store.unmarkActiveFileDirty()
    },
    [wbStoreApi]
  )

  // —— 编辑提交 → worker ——
  const handleCellCommit = useCallback(
    async (r: number, c: number, text: string): Promise<{ display: string } | null> => {
      const client = clientRef.current
      if (!client) return null
      const response = await client.applyEdit(activeSheet, r, c, text)
      if (response.type === 'applyEdit' && response.ok) {
        reportEditCount(response.editCount)
        setCanUndo(response.canUndo)
        setCanRedo(response.canRedo)
        // 复制通道（评审 I6）读 cellMeta.v：单格编辑不走全量重取，meta 必须同步，
        // 否则用户看到新值复制出编辑前旧值（规格审计 P1 / 实机 D1）。worker 在
        // applyEdit 响应里携带推断终值（与 typedSheet pending 叠加完全同源），
        // 零推断分叉；null 编辑删 v 使复制回退显示串。
        if ('editMeta' in response && response.editMeta) {
          const editMeta = response.editMeta
          setCellMeta((prev) => {
            const key = `${r}:${c}`
            const meta = { ...(prev[key] ?? {}) }
            if ('cleared' in editMeta && editMeta.cleared) {
              delete meta.v
            } else if ('v' in editMeta) {
              meta.v = editMeta.v
            }
            if (editMeta.date) meta.date = true
            return { ...prev, [key]: meta }
          })
        }
        return { display: response.display }
      }
      return null
    },
    [activeSheet, reportEditCount]
  )

  const handleDisplayUpdate = useCallback((r: number, c: number, display: string) => {
    setSheetData((prev) => {
      if (!prev) return prev
      const rows = prev.rows.map((row, ri) => {
        if (ri !== r) return row
        const next = row.slice()
        while (next.length <= c) next.push('')
        next[c] = display
        return next
      })
      return { ...prev, rows }
    })
  }, [])

  // 编辑栏提交通道：与网格编辑共用 worker 提交，成功后同步本地 rows 显示串
  const handleFormulaBarCommit = useCallback(
    async (r: number, c: number, text: string): Promise<{ display: string } | null> => {
      const result = await handleCellCommit(r, c, text)
      if (result) handleDisplayUpdate(r, c, result.display)
      return result
    },
    [handleCellCommit, handleDisplayUpdate]
  )

  // —— 批量结果计数反馈：瞬时 pill（3s 消隐），无新增常驻 UI ——
  const showBatchNotice = useCallback((text: string) => {
    if (batchNoticeTimerRef.current !== null) window.clearTimeout(batchNoticeTimerRef.current)
    setBatchNotice(text)
    batchNoticeTimerRef.current = window.setTimeout(() => {
      batchNoticeTimerRef.current = null
      setBatchNotice(null)
    }, 3000)
  }, [])

  useEffect(() => {
    return () => {
      if (batchNoticeTimerRef.current !== null) window.clearTimeout(batchNoticeTimerRef.current)
    }
  }, [])

  // —— 选区合并态上报（工具栏置灰依据）：浅比较过滤高频同值，避免渲染回声 ——
  const handleSelectionInfoChange = useCallback((info: GridSelectionInfo | null) => {
    const prev = gridSelectionRef.current
    const same =
      prev === info ||
      (prev !== null &&
        info !== null &&
        prev.hasSelection === info.hasSelection &&
        prev.canMerge === info.canMerge &&
        prev.canUnmerge === info.canUnmerge &&
        prev.anchor.r === info.anchor.r &&
        prev.anchor.c === info.anchor.c &&
        prev.rowSpan.start === info.rowSpan.start &&
        prev.rowSpan.end === info.rowSpan.end &&
        prev.colSpan.start === info.colSpan.start &&
        prev.colSpan.end === info.colSpan.end)
    if (same) return
    gridSelectionRef.current = info
    setGridSelection(info)
  }, [])

  // —— 结构操作提交：epoch 烘焙成功后重取网格（坐标整体失效）+ 脏标记 ——
  const handleStructuralOp = useCallback(
    async (ops: StructuralOp[]): Promise<{ ok: boolean; error?: string }> => {
      const client = clientRef.current
      if (!client) return { ok: false, error: '编辑会话不可用' }
      const response = await client.applyStructural(activeSheet, ops)
      if (response.type === 'applyStructural' && response.ok) {
        // 结构脏本身即未保存内容（editCount 语义是"值编辑数 + 结构脏标记"）
        reportEditCount(Math.max(editCountRef.current, 1))
        setCanUndo(response.canUndo)
        setCanRedo(response.canRedo)
        setRefreshSerial((n) => n + 1)
        return { ok: true }
      }
      const error = response.type === 'applyStructural' && !response.ok ? response.error : '结构操作失败'
      showBatchNotice(error)
      return { ok: false, error }
    },
    [activeSheet, reportEditCount, showBatchNotice]
  )

  // —— 批量值写入（粘贴/清空共用通道）：计数反馈 + 重取刷新 ——
  const handleBatchEdit = useCallback(
    async (
      edits: { r: number; c: number; text: string }[]
    ): Promise<{ ok: boolean; applied?: number; skipped?: number; error?: string } | null> => {
      const client = clientRef.current
      if (!client) return null
      const response = await client.applyBatchEdits(activeSheet, edits)
      if (response.type === 'applyBatchEdits' && response.ok) {
        reportEditCount(response.editCount)
        setCanUndo(response.canUndo)
        setCanRedo(response.canRedo)
        if (response.applied > 0) {
          let notice = `已写入 ${response.applied} 格`
          if (response.skipped > 0) {
            const reasons: string[] = []
            if (response.skippedCovered > 0) reasons.push(`合并覆盖 ${response.skippedCovered}`)
            if (response.skippedLocked > 0) reasons.push(`锁定 ${response.skippedLocked}`)
            if (response.skippedLimit > 0) reasons.push(`超范围 ${response.skippedLimit}`)
            notice += `，跳过 ${response.skipped} 格${reasons.length > 0 ? `（${reasons.join('，')}）` : ''}`
          }
          showBatchNotice(notice)
          setRefreshSerial((n) => n + 1)
        } else if (response.skipped > 0) {
          showBatchNotice(`没有可写入的单元格（跳过 ${response.skipped} 格）`)
        }
        return { ok: true, applied: response.applied, skipped: response.skipped }
      }
      const error = response.type === 'applyBatchEdits' && !response.ok ? response.error : '批量写入失败'
      showBatchNotice(error)
      return { ok: false, error }
    },
    [activeSheet, reportEditCount, showBatchNotice]
  )

  // —— 样式编辑（v3）：纯记账无装配。含 numFmt 时显示串变化需全量重取（与批量写入同路）；
  //  纯字体类只重取 typedSheet（meta 增量同步行内样式，网格不重挂避免闪烁） ——
  const handleApplyStyle = useCallback(
    async (style: XlsxStyleDelta): Promise<{ ok: boolean; error?: string }> => {
      const client = clientRef.current
      const selection = gridSelectionRef.current
      if (!client || !selection?.hasSelection) return { ok: false, error: '没有选区' }
      const range = {
        startRow: selection.rowSpan.start,
        endRow: selection.rowSpan.end,
        startColumn: selection.colSpan.start,
        endColumn: selection.colSpan.end
      }
      const response = await client.applyStyle(activeSheet, range, style)
      if (response.type === 'applyStyle' && response.ok) {
        reportEditCount(response.editCount)
        setCanUndo(response.canUndo)
        setCanRedo(response.canRedo)
        if (style.numberFormat !== undefined) {
          setRefreshSerial((n) => n + 1)
        } else {
          const typedAfter = await client.typedSheet(activeSheet)
          if (typedAfter.type === 'typedSheet' && typedAfter.ok) {
            setCellMeta(typedAfter.cells)
            setStructurePerms(typedAfter.structurePerms)
          }
        }
        return { ok: true }
      }
      const error = response.type === 'applyStyle' && !response.ok ? response.error : '样式设置失败'
      showBatchNotice(error)
      return { ok: false, error }
    },
    [activeSheet, reportEditCount, showBatchNotice]
  )

  // —— 撤销/重做（v3 §3）：全量重取 + 选区复位（恢复后坐标系可能本质不同） ——
  const handleUndoRedo = useCallback(
    async (direction: 'undo' | 'redo'): Promise<{ ok: boolean }> => {
      const client = clientRef.current
      if (!client) return { ok: false }
      const response = direction === 'undo' ? await client.undo() : await client.redo()
      if (response.type === direction && response.ok) {
        reportEditCount(response.editCount)
        setCanUndo(response.canUndo)
        setCanRedo(response.canRedo)
        setRefreshSerial((n) => n + 1)
        setGridResetSerial((n) => n + 1)
        return { ok: true }
      }
      // 失败反馈（规格 §5.3）：按钮置灰管不住键盘通道，历史为空时给用户明确响应
      const error =
        response.type === direction && !response.ok
          ? response.error
          : direction === 'undo'
            ? '没有可撤销的操作'
            : '没有可重做的操作'
      showBatchNotice(error)
      return { ok: false }
    },
    [reportEditCount, showBatchNotice]
  )

  const handleUndo = useCallback(async (): Promise<{ ok: boolean }> => handleUndoRedo('undo'), [handleUndoRedo])
  const handleRedo = useCallback(async (): Promise<{ ok: boolean }> => handleUndoRedo('redo'), [handleUndoRedo])

  // —— 保存链：worker 装配验证 → officeedit:write（baseMtime 冲突检测） ——
  const doSave = useCallback(
    async (force: boolean): Promise<{ saved: boolean; reason?: 'conflict' | 'error'; conflict?: { diskMtime: number; diskSize: number } }> => {
      const client = clientRef.current
      if (!client || !workspacePath || !activeFilePath) return { saved: false, reason: 'error' }
      const saveResponse = await client.save()
      if (saveResponse.type !== 'save' || !saveResponse.ok) {
        return { saved: false, reason: 'error' }
      }
      if (saveResponse.noop) {
        // 空编辑：无写入（mtime 不变），直接按已保存处理
        reportEditCount(0)
        // 不可调用 discardEdits（规格审计 P0-1）：noop 路径本就无 pending 可清，
        // 而 v3 的 discard 会清空撤销日志——重复 Ctrl+S 的肌肉记忆会把
        // 跨保存点保留的撤销栈静默抹掉（规格 §3.3：撤销可穿越保存点）。
        return { saved: true }
      }
      const writeResult = await window.api.officeEditWrite({
        workspaceRoot: workspacePath,
        relativePath: activeFilePath,
        bytes: saveResponse.bytes,
        baseMtime: mtimeRef.current,
        force
      })
      if (!writeResult.success || !writeResult.data) {
        return { saved: false, reason: 'error' }
      }
      if ('conflict' in writeResult.data) {
        return {
          saved: false,
          reason: 'conflict',
          conflict: { diskMtime: writeResult.data.diskMtime, diskSize: writeResult.data.diskSize }
        }
      }
      // 写入成功：worker 以落盘字节重建基线（编辑已保存、清空 pending），UI 无需重挂载
      mtimeRef.current = writeResult.data.mtime
      const bytes = saveResponse.bytes
      const rebaseBuffer =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? (bytes.buffer as ArrayBuffer)
          : (bytes.slice().buffer as ArrayBuffer)
      await client.rebase(rebaseBuffer)
      reportEditCount(0)
      // 保存后基线整体推进：cellMeta 仍持旧 epoch 快照，不重取会让复制通道继续
      // 产出保存前的陈旧值（实机验收 D1 的后半段）。只重取 typedSheet——网格
      // 显示串保存前后一致无需全量重取（避免选区被 resetSerial 一并清掉）。
      const typedAfter = await client.typedSheet(activeSheet)
      if (typedAfter.type === 'typedSheet' && typedAfter.ok) {
        setCellMeta(typedAfter.cells)
        setStructurePerms(typedAfter.structurePerms)
      }
      return { saved: true }
    },
    [workspacePath, activeFilePath, reportEditCount, activeSheet]
  )

  const handleSaveOutcome = useCallback(
    (outcome: { saved: boolean; reason?: 'conflict' | 'error'; conflict?: { diskMtime: number; diskSize: number } }) => {
      if (outcome.saved) {
        setSaveState('saved')
        setConflict(null)
        return
      }
      if (outcome.reason === 'conflict' && outcome.conflict) {
        setSaveState('error')
        const baseMtime = mtimeRef.current
        setConflict({ ...outcome.conflict, baseMtime })
        return
      }
      setSaveState('error')
    },
    []
  )

  // —— store 保存链接管 ——
  useEffect(() => {
    const store = wbStoreApi.getState()
    const handler = async () => {
      setSaveState('saving')
      const outcome = await doSave(false)
      handleSaveOutcome(outcome)
      const reason = outcome.reason === 'conflict' ? ('conflict' as const) : ('error' as const)
      return outcome.saved ? { saved: true } : { saved: false, reason }
    }
    store.setOfficeEditSaveHandler(handler)
    return () => {
      const current = wbStoreApi.getState()
      if (current.officeEditSaveHandler === handler) {
        current.setOfficeEditSaveHandler(null)
      }
    }
  }, [wbStoreApi, doSave, handleSaveOutcome])

  // —— 离开守卫 ——
  const finishLeaveRequest = useCallback((decision: HtmlEditLeaveDecision) => {
    const request = leaveRequestRef.current
    leaveRequestRef.current = null
    setLeaveDialogOpen(false)
    request?.resolve(decision)
  }, [])

  const requestLeaveEdit = useCallback((): Promise<HtmlEditLeaveDecision> => {
    if (editCountRef.current === 0) {
      return Promise.resolve('saved')
    }
    if (leaveRequestRef.current) return leaveRequestRef.current.promise
    let resolve!: (decision: HtmlEditLeaveDecision) => void
    const promise = new Promise<HtmlEditLeaveDecision>((next) => {
      resolve = next
    })
    leaveRequestRef.current = { promise, resolve }
    setLeaveDialogOpen(true)
    return promise
  }, [])

  useEffect(() => {
    const store = wbStoreApi.getState()
    store.setHtmlEditLeaveGuard(requestLeaveEdit)
    return () => {
      const current = wbStoreApi.getState()
      if (current.htmlEditLeaveGuard === requestLeaveEdit) {
        current.setHtmlEditLeaveGuard(null)
      }
    }
  }, [requestLeaveEdit, wbStoreApi])

  useEffect(() => {
    return () => {
      const request = leaveRequestRef.current
      leaveRequestRef.current = null
      request?.resolve('cancelled')
    }
  }, [])

  const handleConfirmSaveAndLeave = useCallback(async () => {
    if (leaveBusy) return
    setLeaveBusy(true)
    const outcome = await doSave(false)
    setLeaveBusy(false)
    handleSaveOutcome(outcome)
    finishLeaveRequest(outcome.saved ? 'saved' : 'cancelled')
  }, [finishLeaveRequest, leaveBusy, doSave, handleSaveOutcome])

  const handleDiscardAndLeave = useCallback(() => {
    const client = clientRef.current
    if (client) void client.discardEdits()
    editCountRef.current = 0
    setEditCount(0)
    const store = wbStoreApi.getState()
    store.unmarkActiveFileDirty()
    wbStoreApi.setState({ saveStatus: 'saved' })
    finishLeaveRequest('discarded')
  }, [finishLeaveRequest, wbStoreApi])

  const handleCancelLeave = useCallback(() => {
    if (leaveBusy) return
    finishLeaveRequest('cancelled')
  }, [finishLeaveRequest, leaveBusy])

  // —— 冲突裁决 ——
  const handleConflictKeepMine = useCallback(async () => {
    setConflict(null)
    setSaveState('saving')
    const outcome = await doSave(true)
    handleSaveOutcome(outcome)
    if (!outcome.saved) setSaveState('error')
  }, [doSave, handleSaveOutcome])

  const handleConflictTakeDisk = useCallback(() => {
    setConflict(null)
    // 放弃内存改动、重建会话：重挂载即重新 open 磁盘最新字节
    setRemountSerial((n) => n + 1)
    const store = wbStoreApi.getState()
    store.unmarkActiveFileDirty()
    wbStoreApi.setState({ saveStatus: 'saved' })
  }, [wbStoreApi])

  // —— 编辑准入判定（前置到效果注册之前：键盘守卫等 effect 依赖此值） ——
  const canEdit = !activeFileReadOnly && !(opened?.encrypted ?? false) && probe?.editable === true
  const editEnabled = viewMode === 'edit' && canEdit

  // —— Ctrl+S ——
  useEffect(() => {
    if (!props.isActive) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.key.toLowerCase() !== 's') return
      event.preventDefault()
      void wbStoreApi.getState().saveActiveFile()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [props.isActive, wbStoreApi])

  // —— Ctrl+Z/Y 撤销重做（v3，规格审计 P1-2）：文档级 window 监听 + isActive/editEnabled
  //  双闸门——DataTable document 级监听在多 xlsx 标签并存时会跨文档同时触发撤销。
  //  输入框/可编辑区内按键走浏览器原生文本撤销，不外溢到网格历史 ——
  useEffect(() => {
    if (!props.isActive || !editEnabled) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      const target = event.target as HTMLElement | null
      // 网格捕获输入框在捕获态（非编辑进行中）属于网格上下文：Ctrl+Z/Y 是网格历史
      // 语义而非文本撤销（框内无内容，原生文本撤销本就是 no-op）——豁免其不被
      // input 守卫拦截；编辑态输入框无该属性，走原生文本撤销不变
      if (
        !target?.hasAttribute?.('data-grid-input') &&
        (target?.isContentEditable || target?.closest('input, textarea, [contenteditable="true"]'))
      ) return
      event.preventDefault()
      if (key === 'z' && event.shiftKey) {
        void handleRedo()
      } else if (key === 'z') {
        void handleUndo()
      } else {
        void handleRedo()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [props.isActive, editEnabled, handleUndo, handleRedo])

  // —— 预览/编辑切换 ——
  const switcher = (
    <div className="flex items-center gap-1 mr-2 select-none">
      {(saveState !== 'idle' || editCount > 0) && (
        <span className="flex items-center gap-1 text-label text-text-secondary">
          {saveState === 'saving' ? (
            <>
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
              <span>保存中</span>
            </>
          ) : saveState === 'error' ? (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />
              <span>保存失败</span>
            </>
          ) : editCount > 0 ? (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500/80" />
              <span>未保存</span>
            </>
          ) : (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500/80" />
              <span>已保存</span>
            </>
          )}
        </span>
      )}
      <div className="flex items-center rounded-lg bg-black/[0.08] dark:bg-white/[0.06] reader-dark:bg-white/[0.06] p-0.5">
        <button
          type="button"
          onClick={() => setViewMode('preview')}
          className={`px-2 py-0.5 rounded-md text-label transition-colors ${
            viewMode === 'preview'
              ? 'bg-white dark:bg-white/[0.12] reader-dark:bg-white/[0.12] shadow-sm font-medium text-text-primary dark:text-[#f4f4f5] reader-dark:text-[#f4f4f5]'
              : 'text-text-secondary hover:text-text-primary'
          }`}
        >
          预览
        </button>
        <button
          type="button"
          disabled={!canEdit}
          onClick={() => setViewMode('edit')}
          className={`px-2 py-0.5 rounded-md text-label transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
            viewMode === 'edit'
              ? 'bg-white dark:bg-white/[0.10] reader-dark:bg-white/[0.10] shadow-sm font-medium text-primary'
              : 'text-text-secondary hover:text-text-primary'
          }`}
          title={
            canEdit
              ? undefined
              : activeFileReadOnly
                ? '另一面板正在编辑此文件'
                : opened?.encrypted
                  ? '文档受密码保护'
                  : probe?.workbookLocked
                    ? '工作簿结构受保护'
                    : undefined
          }
        >
          编辑
        </button>
      </div>
    </div>
  )

  return (
    <ReaderCanvasProvider theme={scopedReaderTheme}>
    <div
      {...readerScopeAttributes(scopedReaderTheme)}
      className={`flex-1 h-full flex flex-col overflow-hidden select-text ${
        previewing ? 'reader-canvas-surface text-text-primary' : 'bg-slate-100 dark:bg-gray-900'
      }`}
    >
      <PreviewHeader
        theme={previewing ? readerTheme.mode : appTheme}
        left={
          <>
            <FileTypeIcon node={fileNode} className="w-[19px] h-[19px]" />
            <span className="font-medium text-text-primary truncate" title={activeFilePath || ''}>
              {activeFilePath}
            </span>
          </>
        }
        right={
          <>
            {switcher}
            <button
              type="button"
              onClick={() => {
                if (activeFilePath) void openInSystem(activeFilePath)
              }}
              className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 hover:text-text-primary transition-colors"
              title="使用系统默认程序打开"
            >
              <AppIcon name="open_in_new" size={19} />
            </button>
            <button
              type="button"
              onClick={() => {
                if (activeFilePath) void revealFile(activeFilePath)
              }}
              className="w-8 h-8 flex items-center justify-center rounded-md hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10 hover:text-text-primary transition-colors"
              title="在系统资源管理器中定位"
            >
              <AppIcon name="folder_open" size={19} />
            </button>
          </>
        }
      />

      {sheetData && (
        <WorkbenchXlsxToolbar
          editingEnabled={editEnabled}
          selection={gridSelection}
          perms={structurePerms}
          dirty={editCount > 0}
          saving={saveState === 'saving'}
          gridRef={gridRef}
          canUndo={canUndo}
          canRedo={canRedo}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onApplyStyle={handleApplyStyle}
          cellMeta={cellMeta}
        />
      )}

      {sheetData && (
        <WorkbenchXlsxFormulaBar
          anchor={gridSelection?.hasSelection ? gridSelection.anchor : null}
          merges={sheetData.merges}
          rows={sheetData.rows}
          cellMeta={cellMeta}
          editingEnabled={editEnabled}
          onCommit={handleFormulaBarCommit}
        />
      )}

      <div className="flex-1 w-full h-full relative overflow-hidden">
        {oversized ? (
          <PreviewFallbackState
            theme={previewing ? readerTheme.mode : appTheme}
            icon={
              <div className="w-16 h-16 rounded-2xl bg-amber-500/10 flex items-center justify-center text-amber-500 mb-4">
                <FileTypeIcon node={fileNode} className="w-[30px] h-[30px]" />
              </div>
            }
            title="表格超出内嵌预览上限"
            description={
              <>
                该文件大小为 <span className="font-semibold text-text-primary">{formattedSize}</span>，超过工作台
                10MB 的内嵌预览上限。可用系统默认应用打开查看与编辑。
              </>
            }
            actionLabel="在本地打开"
            onAction={() => {
              if (activeFilePath) void openInSystem(activeFilePath)
            }}
          />
        ) : opened?.encrypted || loadFailed ? (
          <PreviewFallbackState
            theme={previewing ? readerTheme.mode : appTheme}
            icon={<AppIcon name="error" size={24} className="text-rose-400 mb-2" />}
            title={opened?.encrypted ? '文档受密码保护，无法预览或编辑' : '未能渲染这份表格'}
            description={opened?.encrypted ? '' : loadError || '文件已损坏或格式不受支持，可用系统默认应用打开'}
            actionLabel="在本地打开"
            onAction={() => {
              if (activeFilePath) void openInSystem(activeFilePath)
            }}
          />
        ) : sheetData ? (
          <WorkbenchDataTable
            ref={gridRef}
            surface={previewing ? 'reader' : 'app'}
            rows={sheetData.rows}
            colCount={sheetData.colCount}
            merges={sheetData.merges}
            resetKey={`${activeSheet}:${gridResetSerial}`}
            onSelectionInfoChange={handleSelectionInfoChange}
            isActive={props.isActive}
            editing={
              editEnabled
                ? {
                    cellMeta,
                    onCommit: handleCellCommit,
                    onDisplayUpdate: handleDisplayUpdate,
                    structurePerms: structurePerms ?? undefined,
                    rowHeights,
                    colWidths,
                    onStructuralOp: handleStructuralOp,
                    onBatchEdit: handleBatchEdit
                  }
                : undefined
            }
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-text-secondary text-body">
            <AppIcon name="refresh" size={19} className="animate-spin mr-2" />
            正在解析工作表
          </div>
        )}

      </div>

      {/* 底部 footer：sheet 切换（左）+ 发送到 AI / 批量计数 / 文件大小（右），对齐 Excel 底栏习惯 */}
      <div className="h-9 px-3 flex items-center gap-1 shrink-0 bg-white/60 dark:bg-gray-800/60 reader-dark:bg-zinc-900/60 border-t border-black/5 dark:border-white/5 reader-dark:border-white/5 select-none">
        <div className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
          {sheetNames.length > 1 &&
          sheetNames.map((name, index) => (
            <button
              key={`${index}:${name}`}
              type="button"
              onClick={() => setActiveSheet(index)}
              className={`px-2.5 py-1 rounded-md text-label whitespace-nowrap transition-colors ${
                index === activeSheet
                  ? 'bg-primary-fill/10 text-primary font-medium'
                  : 'text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10 reader-dark:hover:bg-white/10'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <WorkbenchSendToAiButton size="sm" />
          {batchNotice && (
            <span className="flex items-center rounded-full border border-black/5 bg-white/95 px-3 py-1 text-label text-text-secondary dark:border-white/10 dark:bg-gray-900/90 reader-dark:border-white/10 reader-dark:bg-gray-900/90">
              <span className="whitespace-nowrap">{batchNotice}</span>
            </span>
          )}
          {formattedSize && (
            <PreviewMetaPill title={`大小 ${formattedSize}`}>
              <span className="whitespace-nowrap">{formattedSize}</span>
            </PreviewMetaPill>
          )}
        </div>
      </div>

      {leaveDialogOpen && (
        <WorkbenchHtmlEditLeaveDialog
          busy={leaveBusy}
          onSave={() => void handleConfirmSaveAndLeave()}
          onDiscard={handleDiscardAndLeave}
          onCancel={handleCancelLeave}
        />
      )}

      {conflict && (
        <Modal open onClose={() => setConflict(null)} size="sm" variant="glass" className="p-5 text-body">
          <div>
            <div className="flex items-center justify-between font-semibold text-text-primary">
              <h3 className="text-title flex items-center gap-2">
                <AppIcon name="warning" size={19} className="text-amber-500" />
                文件在磁盘上被修改
              </h3>
              <button
                type="button"
                onClick={() => setConflict(null)}
                className="text-text-secondary transition-colors hover:text-text-primary"
                title="关闭"
                aria-label="关闭"
              >
                <AppIcon name="close" size={19} />
              </button>
            </div>

            <dl className="mt-4 space-y-1.5 text-body">
              <div className="flex justify-between">
                <dt className="text-text-secondary">磁盘版本</dt>
                <dd className="tabular-nums text-text-primary">
                  {formatMtime(conflict.diskMtime)} · {formatBytes(conflict.diskSize)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-text-secondary">编辑基线</dt>
                <dd className="tabular-nums text-text-primary">{formatMtime(conflict.baseMtime)}</dd>
              </div>
            </dl>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConflict(null)
                  if (activeFilePath) void openInSystem(activeFilePath)
                }}
                className="mr-auto rounded-lg px-2.5 py-1.5 text-body font-medium text-text-secondary transition-colors hover:bg-black/5 dark:hover:bg-white/5 reader-dark:hover:bg-white/5"
              >
                系统打开查看
              </button>
              <button
                type="button"
                onClick={handleConflictTakeDisk}
                className="rounded-lg border border-black/10 px-3 py-1.5 text-body font-medium text-text-secondary transition-colors hover:bg-black/5 dark:border-white/10 dark:hover:bg-white/5 reader-dark:border-white/10 reader-dark:hover:bg-white/5"
                title="放弃未保存的改动，载入磁盘最新版本"
              >
                重载磁盘版
              </button>
              <button
                type="button"
                onClick={() => void handleConflictKeepMine()}
                className="rounded-lg bg-amber-500/90 px-3 py-1.5 text-body font-medium text-white shadow-sm transition-colors hover:bg-amber-500"
                title="用当前编辑内容覆盖磁盘版本"
              >
                保留我的修改
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
    </ReaderCanvasProvider>
  )
}
