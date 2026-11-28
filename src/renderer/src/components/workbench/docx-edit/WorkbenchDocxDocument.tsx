/**
 * .docx 文档容器：预览/编辑双 tab + 保存链 + 离开守卫 + 冲突裁决（impl-plan 第 7 节）。
 *
 * - 探针：挂载时一次 officeedit:open（parse+特征探测合一）；editable=false 编辑 tab 不出现；
 * - 双 tab：编辑会话一旦建立保活隐藏（撤销栈/光标状态保留），预览切换回时若期间有落盘则重建；
 * - 保存：officeEditSaveHandler 接管 store saveActiveFile 的字节分叉（7.2 节）；
 * - 离开守卫：复用 HtmlEditLeaveDialog 三态语义（保存并退出/放弃/取消）；
 * - 冲突：二进制简化裁决（7.5 节）——保留我的（强制写）/重载磁盘版（重建会话）/系统查看。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import { useWorkbenchPaneStoreApi } from '../../../store/workbenchPaneContext'
import { AppIcon } from '../../icons/AppIcon'
import Modal from '../../ui/Modal'
import WorkbenchDocxPreview from '../WorkbenchDocxPreview'
import WorkbenchHtmlEditLeaveDialog from '../WorkbenchHtmlEditLeaveDialog'
import { WorkbenchDocxEditor, type WorkbenchDocxEditorHandle } from './WorkbenchDocxEditor'
import type {
  OfficeEditModel,
  OfficeEditSaveResult,
  OfficeEditConflictInfo
} from '../../../../../shared/types/officeEdit'
import type { HtmlEditLeaveDecision } from '../../../store/workbenchStore'

type ViewMode = 'preview' | 'edit'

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

interface WorkbenchDocxDocumentProps {
  isActive: boolean
}

export default function WorkbenchDocxDocument(props: WorkbenchDocxDocumentProps): JSX.Element {
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const wbStoreApi = useWorkbenchPaneStoreApi()

  const [viewMode, setViewMode] = useState<ViewMode>('preview')
  const [editSession, setEditSession] = useState<{ sessionId: string; model: OfficeEditModel } | null>(null)
  const [editorMounted, setEditorMounted] = useState(false)
  const [previewEpoch, setPreviewEpoch] = useState(0)
  const [appliedEpoch, setAppliedEpoch] = useState(0)
  const [conflict, setConflict] = useState<OfficeEditConflictInfo | null>(null)
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false)
  const [leaveBusy, setLeaveBusy] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')

  const editorRef = useRef<WorkbenchDocxEditorHandle | null>(null)
  const leaveRequestRef = useRef<{
    promise: Promise<HtmlEditLeaveDecision>
    resolve: (decision: HtmlEditLeaveDecision) => void
  } | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const reopenSerialRef = useRef(0)

  // —— 探针：挂载时一次 open（parse+探测合一）。只读租约面板不开编辑入口。 ——
  useEffect(() => {
    if (!workspacePath || !activeFilePath || activeFileReadOnly) return
    let cancelled = false
    const serial = ++reopenSerialRef.current
    void (async () => {
      try {
        const res = await window.api.officeEditOpen(workspacePath, activeFilePath)
        if (cancelled || serial !== reopenSerialRef.current) {
          // 陈旧探针的会话立即归还（竞态防守：组件已换文件/卸载/重建）
          if (res.success && res.data?.sessionId) {
            void window.api.officeEditClose(workspacePath, res.data.sessionId)
          }
          return
        }
        if (!res.success || !res.data) return
        if (res.data.editable && res.data.sessionId && res.data.model) {
          sessionIdRef.current = res.data.sessionId
          setEditSession({ sessionId: res.data.sessionId, model: res.data.model })
        }
      } catch (err) {
        console.warn('[docx] probe failed:', err)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [workspacePath, activeFilePath, activeFileReadOnly])

  // —— 会话生命周期：卸载/换文件时归还字节与解析产物 ——
  useEffect(() => {
    return () => {
      const sessionId = sessionIdRef.current
      const root = workspacePath
      sessionIdRef.current = null
      if (root && sessionId) {
        void window.api.officeEditClose(root, sessionId)
      }
    }
  }, [workspacePath, activeFilePath])

  // —— 浅色表面上报：编辑态恒浅色；预览态跟随主题 ——
  const docxBackgroundTheme = useWorkbenchStore((s) => s.docxBackgroundTheme)
  useEffect(() => {
    const store = wbStoreApi.getState()
    store.setLightPreviewSurface(viewMode === 'edit' || docxBackgroundTheme !== 'dark')
    return () => {
      wbStoreApi.getState().setLightPreviewSurface(false)
    }
  }, [viewMode, docxBackgroundTheme, wbStoreApi])

  // —— 保存结果回流：成功后预览标记过期；冲突弹裁决 ——
  const handleSaveResult = useCallback((result: OfficeEditSaveResult) => {
    if (result.status === 'saved') {
      setSaveState('saved')
      setConflict(null)
      setPreviewEpoch((epoch) => epoch + 1)
      return
    }
    if (result.status === 'skipped-identical') {
      setSaveState('saved')
      setConflict(null)
      return
    }
    if (result.status === 'conflict') {
      setSaveState('error')
      setConflict(result.conflict)
      return
    }
    setSaveState('error')
  }, [])

  // —— store 保存链字节分叉：Ctrl+S / 关闭守卫 / 自动触发的保存全部落此 ——
  useEffect(() => {
    if (!editorMounted) return
    const store = wbStoreApi.getState()
    store.setOfficeEditSaveHandler(async () => {
      const editor = editorRef.current
      if (!editor) return { saved: false, reason: 'error' as const }
      setSaveState('saving')
      const result = await editor.saveNow(false)
      const reason = result.reason === 'conflict' ? ('conflict' as const) : ('error' as const)
      return result.saved ? { saved: true } : { saved: false, reason }
    })
    return () => {
      wbStoreApi.getState().setOfficeEditSaveHandler(null)
    }
  }, [editorMounted, wbStoreApi])

  // —— 离开守卫：编辑会话建立即注册（编辑内容跨 tab 保活，守卫不随 tab 切换卸载） ——
  const finishLeaveRequest = useCallback((decision: HtmlEditLeaveDecision) => {
    const request = leaveRequestRef.current
    leaveRequestRef.current = null
    setLeaveDialogOpen(false)
    request?.resolve(decision)
  }, [])

  const requestLeaveEdit = useCallback((): Promise<HtmlEditLeaveDecision> => {
    if (!editorRef.current?.hasUnsavedChanges()) {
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
    if (!editorMounted) return
    const store = wbStoreApi.getState()
    store.setHtmlEditLeaveGuard(requestLeaveEdit)
    return () => {
      wbStoreApi.getState().setHtmlEditLeaveGuard(null)
    }
  }, [editorMounted, requestLeaveEdit, wbStoreApi])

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
    const editor = editorRef.current
    const result = editor ? await editor.saveNow(false) : { saved: false }
    setLeaveBusy(false)
    // 保存失败/冲突时留在编辑态（冲突弹窗/状态提示接管），不放行离开
    finishLeaveRequest(result.saved ? 'saved' : 'cancelled')
  }, [finishLeaveRequest, leaveBusy])

  const handleDiscardAndLeave = useCallback(() => {
    editorRef.current?.discardAndReload()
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
    const editor = editorRef.current
    if (!editor) return
    setSaveState('saving')
    const result = await editor.saveNow(true)
    if (!result.saved) setSaveState('error')
  }, [])

  const handleConflictTakeDisk = useCallback(() => {
    setConflict(null)
    if (!workspacePath || !editSession) return
    // 放弃内存改动、重建会话：关闭旧会话后重新 open 解析最新磁盘字节
    void window.api.officeEditClose(workspacePath, editSession.sessionId)
    sessionIdRef.current = null
    const serial = ++reopenSerialRef.current
    void (async () => {
      const res = await window.api.officeEditOpen(workspacePath, activeFilePath ?? '')
      if (serial !== reopenSerialRef.current) {
        if (res.success && res.data?.sessionId) {
          void window.api.officeEditClose(workspacePath, res.data.sessionId)
        }
        return
      }
      if (res.success && res.data?.editable && res.data.sessionId && res.data.model) {
        sessionIdRef.current = res.data.sessionId
        setEditSession({ sessionId: res.data.sessionId, model: res.data.model })
        setPreviewEpoch((epoch) => epoch + 1)
        setAppliedEpoch((epoch) => epoch + 1)
      }
    })()
    const store = wbStoreApi.getState()
    store.unmarkActiveFileDirty()
    wbStoreApi.setState({ saveStatus: 'saved' })
  }, [workspacePath, activeFilePath, editSession, wbStoreApi])

  // —— 进入编辑 ——
  const enterEdit = useCallback(() => {
    if (!editSession) return
    setEditorMounted(true)
    setViewMode('edit')
  }, [editSession])

  const exitToPreview = useCallback(() => {
    // 回到预览：若期间有落盘（或冲突裁决重载）则重建预览对齐磁盘版本；
    // 未落盘的编辑内容在预览里不可见是既有语义（预览=磁盘已保存版本）
    setAppliedEpoch(previewEpoch)
    setViewMode('preview')
  }, [previewEpoch])

  // —— Ctrl+S ——
  useEffect(() => {
    if (!props.isActive) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.key.toLowerCase() !== 's') return
      if (!editorMounted) return
      event.preventDefault()
      void wbStoreApi.getState().saveActiveFile()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [props.isActive, editorMounted, wbStoreApi])

  // —— 模式切换控件（两 tab 共用同一实现，分别插进各自顶栏） ——
  const switcher = editSession ? (
    <div className="flex items-center rounded-lg bg-black/[0.06] dark:bg-white/10 p-0.5 mr-1">
      <button
        type="button"
        onClick={exitToPreview}
        className={`px-2 py-0.5 rounded-md text-label transition-colors ${
          viewMode === 'preview' ? 'bg-white shadow-sm font-medium text-text-primary' : 'text-text-secondary hover:text-text-primary'
        }`}
        title="文档渲染预览（磁盘已保存版本）"
      >
        预览
      </button>
      <button
        type="button"
        onClick={enterEdit}
        className={`px-2 py-0.5 rounded-md text-label transition-colors ${
          viewMode === 'edit' ? 'bg-white shadow-sm font-medium text-primary' : 'text-text-secondary hover:text-text-primary'
        }`}
        title="编辑模式（Ctrl+S 保存）"
      >
        编辑
      </button>
    </div>
  ) : null

  const saveStateChip = editorMounted && viewMode === 'edit' ? (
    <span className="flex items-center gap-1 mr-1 text-label text-text-secondary select-none">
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
      ) : saveState === 'saved' ? (
        <>
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500/80" />
          <span>已保存</span>
        </>
      ) : null}
    </span>
  ) : null

  const headerExtra = (
    <>
      {saveStateChip}
      {switcher}
    </>
  )

  return (
    <div className="docx-document-root">
      {/* 预览：保活常驻（隐藏不重渲染）；有落盘后切回时重建对齐磁盘版本 */}
      <div className={`flex-1 min-h-0 flex flex-col${viewMode === 'preview' ? '' : ' docx-mode-hidden'}`}>
        <WorkbenchDocxPreview key={appliedEpoch} headerExtra={headerExtra} />
      </div>

      {/* 编辑：保活常驻（撤销栈/编辑态保留） */}
      {editorMounted && editSession && workspacePath && (
        <div className={`flex-1 min-h-0 flex flex-col${viewMode === 'edit' ? '' : ' docx-mode-hidden'}`}>
          <div className="h-9 px-3 flex items-center justify-end gap-1 bg-white/80 border-b border-black/5 shrink-0 select-none">
            {saveStateChip}
            {switcher}
          </div>
          <WorkbenchDocxEditor
            key={editSession.sessionId}
            ref={editorRef}
            workspaceRoot={workspacePath}
            sessionId={editSession.sessionId}
            model={editSession.model}
            onSaveResult={handleSaveResult}
          />
        </div>
      )}

      {leaveDialogOpen && (
        <WorkbenchHtmlEditLeaveDialog
          busy={leaveBusy}
          onSave={() => void handleConfirmSaveAndLeave()}
          onDiscard={handleDiscardAndLeave}
          onCancel={handleCancelLeave}
        />
      )}

      {conflict && (
        <Modal
          open
          onClose={() => setConflict(null)}
          size="sm"
          variant="glass"
          className="p-5 text-body"
        >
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
                <dt className="text-text-secondary">打开时</dt>
                <dd className="tabular-nums text-text-primary">{formatMtime(conflict.sessionMtime)}</dd>
              </div>
            </dl>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setConflict(null)
                  if (activeFilePath) void openInSystem(activeFilePath)
                }}
                className="mr-auto rounded-lg px-2.5 py-1.5 text-body font-medium text-text-secondary transition-colors hover:bg-black/5 dark:hover:bg-white/5"
              >
                系统打开查看
              </button>
              <button
                type="button"
                onClick={handleConflictTakeDisk}
                className="rounded-lg border border-black/10 px-3 py-1.5 text-body font-medium text-text-secondary transition-colors hover:bg-black/5 dark:border-white/10 dark:hover:bg-white/5"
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
  )
}