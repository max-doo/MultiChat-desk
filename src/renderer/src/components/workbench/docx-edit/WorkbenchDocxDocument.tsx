/**
 * .docx 文档容器：统一编辑器表面 + 预览/编辑双 tab（仅切换只读态）+ 保存链 + 离开守卫 + 冲突裁决（字节契约版）。
 *
 * 新架构（genoffice TipTap 深移植）：
 * - 编辑内核为 vendored genoffice TipTap 全量编辑器（GenOfficeEditorShell），
 *   parse/装配（saveDocx 往返保真）全在渲染层完成；
 * - officeedit:open 只取字节+mtime 基线（不再预解析），officeedit:write 带 baseMtime 冲突检测；
 * - 预览/编辑同一编辑器实例常驻：预览即只读态（ribbon 编辑控件随 isEditable=false 自动置灰），
 *   撤销栈/光标跨模式保留；内容始终是内存版本，不再有磁盘版本对照语义；
 * - 离开守卫复用 HtmlEditLeaveDialog 三态语义；冲突为二进制简化裁决。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import { useWorkbenchPaneStoreApi } from '../../../store/workbenchPaneContext'
import { AppIcon } from '../../icons/AppIcon'
import FileTypeIcon from '../FileTypeIcon'
import Modal from '../../ui/Modal'
import WorkbenchSendToAiButton from '../WorkbenchSendToAiButton'
import WorkbenchHtmlEditLeaveDialog from '../WorkbenchHtmlEditLeaveDialog'
import {
  GenOfficeEditorShell,
  type GenOfficeEditorShellHandle,
  type GenOfficeShellSaveOutcome,
} from './genoffice/GenOfficeEditorShell'
import type { HtmlEditLeaveDecision } from '../../../store/workbenchStore'

type ViewMode = 'preview' | 'edit'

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
  const [opened, setOpened] = useState<OpenedFile | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [conflict, setConflict] = useState<{ diskMtime: number; diskSize: number; baseMtime: number } | null>(null)
  const [leaveDialogOpen, setLeaveDialogOpen] = useState(false)
  const [leaveBusy, setLeaveBusy] = useState(false)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [editorDirty, setEditorDirty] = useState(false)
  const [remountSerial, setRemountSerial] = useState(0)

  const editorRef = useRef<GenOfficeEditorShellHandle | null>(null)
  const leaveRequestRef = useRef<{
    promise: Promise<HtmlEditLeaveDecision>
    resolve: (decision: HtmlEditLeaveDecision) => void
  } | null>(null)
  const reopenSerialRef = useRef(0)

  // —— 取字节：officeedit:open 只读字节+mtime 基线（parse 在编辑器内完成）——
  const openBytes = useCallback(async (): Promise<OpenedFile | null> => {
    if (!workspacePath || !activeFilePath) return null
    const res = await window.api.officeEditOpen(workspacePath, activeFilePath)
    if (!res.success || !res.data) return null
    return {
      bytes: res.data.bytes,
      mtime: res.data.mtime,
      hash: res.data.hash,
      fileName: res.data.fileName,
      encrypted: res.data.encrypted === true,
    }
  }, [workspacePath, activeFilePath])

  // —— 打开即装载编辑器：统一表面的单实例（加密/失败时落 fallback） ——
  useEffect(() => {
    setOpened(null)
    setLoadFailed(false)
    setEditorDirty(false)
    setSaveState('idle')
    const serial = ++reopenSerialRef.current
    void (async () => {
      const file = await openBytes()
      if (serial !== reopenSerialRef.current) return
      if (!file) {
        setLoadFailed(true)
        return
      }
      setOpened(file)
    })()
  }, [openBytes])

  // —— 会话生命周期：卸载/换文件时清基线 ——
  useEffect(() => {
    return () => {
      if (workspacePath && activeFilePath) {
        void window.api.officeEditClose(workspacePath, activeFilePath)
      }
    }
  }, [workspacePath, activeFilePath])

  // —— 浅色表面上报：编辑器（含预览只读态）恒浅色 ——
  useEffect(() => {
    const store = wbStoreApi.getState()
    store.setLightPreviewSurface(true)
    return () => {
      wbStoreApi.getState().setLightPreviewSurface(false)
    }
  }, [wbStoreApi])

  // —— 保存结果回流：冲突弹裁决 ——
  const handleSaveOutcome = useCallback((outcome: GenOfficeShellSaveOutcome) => {
    if (outcome.saved) {
      setSaveState('saved')
      setConflict(null)
      return
    }
    if (outcome.reason === 'conflict' && outcome.conflict) {
      setSaveState('error')
      const baseMtime = opened?.mtime ?? outcome.conflict.diskMtime
      setConflict({ ...outcome.conflict, baseMtime })
      return
    }
    setSaveState('error')
  }, [opened])

  // —— store 保存链字节分叉：Ctrl+S / 关闭守卫 / 自动触发的保存全部落此 ——
  useEffect(() => {
    const store = wbStoreApi.getState()
    // 实例身份：守卫/保存链是 store 级单槽位共享资源，同路径多实例或文件切换竞态下
    // 旧实例的 cleanup 不得清除新实例已注册的槽位（见 spec/cdp 验收发现）
    const handler = async () => {
      const editor = editorRef.current
      if (!editor) return { saved: false, reason: 'error' as const }
      setSaveState('saving')
      const outcome = await editor.saveNow(false)
      handleSaveOutcome(outcome)
      const reason = outcome.reason === 'conflict' ? ('conflict' as const) : ('error' as const)
      return outcome.saved ? { saved: true } : { saved: false, reason }
    }
    store.setOfficeEditSaveHandler(handler)
    return () => {
      const current = wbStoreApi.getState()
      // 函数身份比对：仅当槽位仍属本实例时清除
      if (current.officeEditSaveHandler === handler) {
        current.setOfficeEditSaveHandler(null)
      }
    }
  }, [wbStoreApi, handleSaveOutcome])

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
    const editor = editorRef.current
    const outcome = editor ? await editor.saveNow(false) : { saved: false }
    setLeaveBusy(false)
    if (editor) handleSaveOutcome(outcome as GenOfficeShellSaveOutcome)
    // 保存失败/冲突时留在编辑态（冲突弹窗/状态提示接管），不放行离开
    finishLeaveRequest(outcome.saved ? 'saved' : 'cancelled')
  }, [finishLeaveRequest, leaveBusy, handleSaveOutcome])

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
    const outcome = await editor.saveNow(true)
    handleSaveOutcome(outcome)
    if (!outcome.saved) setSaveState('error')
  }, [handleSaveOutcome])

  const handleConflictTakeDisk = useCallback(() => {
    setConflict(null)
    // 放弃内存改动、重建会话：重新 open 拿到磁盘最新字节后整体重挂载编辑器
    const serial = ++reopenSerialRef.current
    void (async () => {
      const file = await openBytes()
      if (!file || serial !== reopenSerialRef.current) return
      setOpened(file)
      setEditorDirty(false)
      setRemountSerial((n) => n + 1)
    })()
    const store = wbStoreApi.getState()
    store.unmarkActiveFileDirty()
    wbStoreApi.setState({ saveStatus: 'saved' })
  }, [openBytes, wbStoreApi])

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

  // —— 预览/编辑切换：同一编辑器实例的只读态开关，插进 ribbon 标签行右侧（trailingActions） ——
  const canEdit = !activeFileReadOnly && !(opened?.encrypted ?? false)
  const switcher = (
    <div className="flex items-center gap-1 mr-2 select-none">
      {(saveState !== 'idle' || editorDirty) && (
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
          ) : editorDirty ? (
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
      <div className="flex items-center rounded-lg bg-black/[0.08] p-0.5">
        <button
          type="button"
          onClick={() => setViewMode('preview')}
          className={`px-2 py-0.5 rounded-md text-label transition-colors ${
            viewMode === 'preview' ? 'bg-white shadow-sm font-medium text-text-primary' : 'text-text-secondary hover:text-text-primary'
          }`}
        >
          预览
        </button>
        <button
          type="button"
          disabled={!canEdit}
          onClick={() => setViewMode('edit')}
          className={`px-2 py-0.5 rounded-md text-label transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
            viewMode === 'edit' ? 'bg-white shadow-sm font-medium text-primary' : 'text-text-secondary hover:text-text-primary'
          }`}
          title={canEdit ? undefined : activeFileReadOnly ? '另一面板正在编辑此文件' : '文档受密码保护'}
        >
          编辑
        </button>
      </div>
    </div>
  )

  const editorReadOnly = viewMode === 'preview' || activeFileReadOnly

  return (
    // select-text：宿主 workbench 内容容器带 select-none，编辑态 contenteditable 会覆盖，
    // 但只读预览态被静默继承导致完全无法划选——在文档根上解除，vendor 自带 chrome
    // （ribbon/菜单/按钮）均有自己的 user-select:none 不受影响。
    <div className="docx-document-root select-text">
      {opened?.encrypted || loadFailed ? (
        // 加密 OOXML（密码保护的 docx）是 CFB 容器而非 zip，解析/回写双向都走不通——
        // 不进入编辑（上游语义：不静默落成无路径空白文档让编辑内容丢失）
        <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 select-none bg-white">
          <div className="w-14 h-14 rounded-2xl bg-amber-500/10 flex items-center justify-center text-amber-500">
            <FileTypeIcon
              node={{
                id: activeFilePath || 'document.docx',
                name: activeFilePath?.split(/[/\\]/).pop() || 'document.docx',
                path: activeFilePath || 'document.docx',
                fullPath: activeFilePath || 'document.docx',
                isDirectory: false,
                extension: '.docx'
              }}
              className="w-[26px] h-[26px]"
            />
          </div>
          <p className="text-body text-text-secondary">
            {opened?.encrypted ? '文档受密码保护，无法预览或编辑' : '无法打开这份文档'}
          </p>
          {activeFilePath && (
            <button
              type="button"
              onClick={() => void openInSystem(activeFilePath)}
              className="rounded-lg border border-black/10 px-3 py-1.5 text-body font-medium text-text-secondary transition-colors hover:bg-black/5"
            >
              在本地打开
            </button>
          )}
        </div>
      ) : opened && workspacePath && activeFilePath ? (
        <>
          <GenOfficeEditorShell
            key={`docx-editor-${remountSerial}`}
            ref={editorRef}
            workspaceRoot={workspacePath}
            relativePath={activeFilePath}
            fileName={opened.fileName}
            bytes={opened.bytes}
            mtime={opened.mtime}
            hash={opened.hash}
            isActive={props.isActive}
            readOnly={editorReadOnly}
            trailingActions={switcher}
            onDirtyChange={(dirty) => {
              setEditorDirty(dirty)
              const store = wbStoreApi.getState()
              if (dirty) store.markActiveFileDirty()
              else store.unmarkActiveFileDirty()
            }}
            onSaveConflict={(info) => {
              const baseMtime = opened.mtime
              setSaveState('error')
              setConflict({ ...info, baseMtime })
            }}
          />
          {/* 发送到 AI：浮于画布右下、状态栏上方（与旧预览一致的位置语义） */}
          <div className="docx-ai-fab">
            <WorkbenchSendToAiButton />
          </div>
        </>
      ) : (
        <div className="flex-1 min-h-0 flex items-center justify-center bg-white select-none">
          <span className="text-body text-text-tertiary">正在打开…</span>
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

      <style>{`
        .docx-document-root {
          position: relative;
          flex: 1 1 0%;
          height: 100%;
          min-height: 0;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        .genoffice-doc-editor {
          flex: 1 1 0%;
          min-height: 0;
          display: flex;
          flex-direction: column;
          overflow: hidden;
          background: var(--canvas, #e8e8e8);
        }
        .docx-ai-fab {
          position: absolute;
          right: 12px;
          bottom: 42px;
          z-index: 30;
        }
        .genoffice-loading-hint {
          position: absolute;
          inset-inline: 0;
          bottom: 12px;
          text-align: center;
          color: var(--color-text-tertiary, #9a9a9a);
          font-size: 12px;
          pointer-events: none;
        }
        .genoffice-status-line {
          position: absolute;
          right: 12px;
          bottom: 8px;
          color: var(--color-text-tertiary, #9a9a9a);
          font-size: 12px;
          pointer-events: none;
        }

      `}</style>
    </div>
  )
}
