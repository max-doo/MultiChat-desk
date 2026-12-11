// Web AI 侧边栏附件 hook：文件拖拽、附件映射、上传锁/代际、上传流程、
// 发送文件/图片/节点事件监听、外部拖拽状态与临时文件清理。
//
// 跨 concern 边界约定：activeFile 保存、workspacePath、拖拽节点与文件操作 API
// 全部由宿主显式传入；上传锁容器（uploadingRef）由宿主持有并共享给生命周期 hook
// 的忙碌判定，本 hook 负责锁的获取/释放/僵死接管与上传代际语义。
// 上传成功仍以页面附件就绪为准，不以事件派发成功为准（逐字保留原判定与重试语义）。

import { useEffect, useState, useRef, useCallback } from 'react'
import type { ModelConfig } from '../../../store/appStore'
import type { SaveActiveFileResult } from '../../../store/workbenchStore'
import type { WebviewCardRef } from '../../WebviewCard'
import { generateFileUploadStateScript, type FileUploadData } from '../../../../../shared/utils/webviewScripts'
import { defaultSelectors } from '../../../../../shared/config/selectors'
import { extractLocalPath, collectLocalPaths } from '../files/WorkbenchFileTree'
import {
  WORKBENCH_SEND_FILE_EVENT,
  WORKBENCH_SEND_IMAGE_EVENT,
  WORKBENCH_UPLOAD_NODES_EVENT,
  type WorkbenchSendFileDetail,
  type WorkbenchSendImageDetail,
  type WorkbenchUploadNodesDetail
} from '../workbenchAiEvents'
import { getFileCategory, type WorkbenchFileNode } from '../../../../../shared/types/workbench'
import { dedupeByKey } from '../agent/filePathUtils'
import { peekMarkdownBlockDrag } from '../markdown/blockDragState'
import {
  dataUrlToBlob,
  getImageExtFromMime,
  rasterizeBlobToPngBlob
} from '../../../utils/imageClipboard'

const SUPPORTED_IMAGE_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
])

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

function mapNodesToUploads(nodes: UploadNode[], workspacePath?: string | null): {
  files: FileUploadData[]
  skippedFolders: string[]
} {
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

/** 上传锁超过该时长仍未释放，视为已僵死，允许新一批上传接管。 */
const UPLOAD_LOCK_STALE_MS = 3 * 60_000

/** 上传锁容器：宿主持有并共享给生命周期 hook 的忙碌判定（结构与原单组件语义一致） */
export interface WebAiUploadLock {
  id: number
  startedAt: number
}

/** 文件操作 API 显式注入（宿主从 window.api 接线，hook 不隐式读取全局） */
export interface WebAiAttachmentFileOps {
  resolveFileUrl: Window['api']['workbench']['resolveFileUrl']
  createTempUploadFile: Window['api']['createTempUploadFile']
  cleanupUploadTemp: Window['api']['cleanupUploadTemp']
}

export interface UseWebAiAttachmentsParams {
  slotId: string
  currentModel: ModelConfig | undefined
  activeFilePath: string | null
  isDirty: boolean
  saveActiveFile: () => Promise<SaveActiveFileResult>
  /** 命令式读取当前 workspacePath（保持原 getState() 时序语义） */
  getWorkspacePath: () => string | null
  /** 命令式读取当前拖拽节点（保持原 getState() 时序语义） */
  getDraggingNodes: () => WorkbenchFileNode[] | null
  setDraggingNodes: (nodes: WorkbenchFileNode[] | null) => void
  fileOps: WebAiAttachmentFileOps
  sidebarRefs: React.MutableRefObject<Map<string, WebviewCardRef>>
  currentModelIdRef: React.MutableRefObject<string | null>
  uploadingRef: React.MutableRefObject<WebAiUploadLock | null>
  ensureSidebarLive: (modelId: string) => Promise<WebviewCardRef | null>
  beginSidebarActivity: (modelId: string) => void
  endSidebarActivity: (modelId: string) => void
  showToast: (type: 'info' | 'success' | 'error', message: string, autoHideMs?: number) => void
  /** 清空当前 toast 并取消其自动隐藏计时器 */
  hideToast: () => void
}

export interface WebAiAttachmentsApi {
  isUploading: boolean
  isExternalFileDragging: boolean
  setIsExternalFileDragging: React.Dispatch<React.SetStateAction<boolean>>
  handleDrop: (e: React.DragEvent) => Promise<void>
  stopWaitingForUpload: () => void
}

export function useWebAiAttachments({
  slotId,
  currentModel,
  activeFilePath,
  isDirty,
  saveActiveFile,
  getWorkspacePath,
  getDraggingNodes,
  setDraggingNodes,
  fileOps,
  sidebarRefs,
  currentModelIdRef,
  uploadingRef,
  ensureSidebarLive,
  beginSidebarActivity,
  endSidebarActivity,
  showToast,
  hideToast
}: UseWebAiAttachmentsParams): WebAiAttachmentsApi {
  const [isExternalFileDragging, setIsExternalFileDragging] = useState(false)
  const uploadGenerationRef = useRef(0)
  const [isUploading, setIsUploading] = useState(false)

  // 全局 dragend/drop/dragleave/keydown 监听：防止拖拽取消或在外部释放时拖拽状态残留
  useEffect(() => {
    const handleDragEndOrDrop = (event?: DragEvent) => {
      if (event?.dataTransfer?.types.includes('Files')) {
        event.preventDefault()
      }
      setIsExternalFileDragging(false)
      if (getDraggingNodes()) {
        setDraggingNodes(null)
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
      if (getDraggingNodes()) {
        setDraggingNodes(null)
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
  }, [getDraggingNodes, setDraggingNodes])

  const uploadFilesToCurrentModel = useCallback(
    async (rawFiles: FileUploadData[], skippedFolders: string[] = []): Promise<void> => {
      if (rawFiles.length === 0) return
      const workspacePath = getWorkspacePath()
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
      getWorkspacePath,
      showToast,
      ensureSidebarLive,
      beginSidebarActivity,
      endSidebarActivity,
      uploadingRef
    ]
  )

  /** 只停止当前批次的等待，不强行中断已派发的拖拽。 */
  const stopWaitingForUpload = useCallback(() => {
    uploadGenerationRef.current += 1
    uploadingRef.current = null
    setIsUploading(false)
    hideToast()
    showToast('info', '已停止等待上传，可以重新拖入文件')
  }, [showToast, hideToast, uploadingRef])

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
              getWorkspacePath()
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
  }, [slotId, uploadFilesToCurrentModel, getWorkspacePath])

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
            const resolved = await fileOps.resolveFileUrl(srcURL)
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

            const temp = await fileOps.createTempUploadFile({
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
            if (tempFilePath) await fileOps.cleanupUploadTemp(tempFilePath)
          }
        })()
      })
    }

    window.addEventListener(WORKBENCH_SEND_IMAGE_EVENT, handleSendImage)
    return () => window.removeEventListener(WORKBENCH_SEND_IMAGE_EVENT, handleSendImage)
  }, [slotId, showToast, uploadFilesToCurrentModel, fileOps])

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
      const workspacePath = getWorkspacePath()
      const dragTypes = e.dataTransfer ? Array.from(e.dataTransfer.types) : []
      const hasExternalFiles = dragTypes.includes('Files')
      const hasWorkspacePayload = dragTypes.includes('application/x-multichat-workspace-files')

      // 外部文件拖拽优先，避免上一次拖拽残留的 draggingNodes 劫持本次上传。
      const currentDragging = hasExternalFiles && !hasWorkspacePayload
        ? null
        : getDraggingNodes()
      if (currentDragging && currentDragging.length > 0) {
        const mapped = mapNodesToUploads(currentDragging, workspacePath)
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
            const mapped = mapNodesToUploads(parsed, workspacePath)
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
    [setDraggingNodes, showToast, uploadFilesToCurrentModel, getWorkspacePath, getDraggingNodes, sidebarRefs, currentModelIdRef, uploadingRef]
  )

  // 侧边栏折叠或 AI 未在视野中时，右侧停靠条把拖拽节点转交给这里；
  // 目标解析已在派发端完成（focusSlotType 路由），这里只做严格匹配消费。
  useEffect(() => {
    const handleUploadNodes = (event: Event) => {
      const detail = (event as CustomEvent<WorkbenchUploadNodesDetail>).detail
      if (!detail?.nodes?.length) return
      if (detail.target !== slotId) return
      const mapped = mapNodesToUploads(detail.nodes, getWorkspacePath())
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
  }, [slotId, setDraggingNodes, showToast, uploadFilesToCurrentModel, getWorkspacePath])

  return {
    isUploading,
    isExternalFileDragging,
    setIsExternalFileDragging,
    handleDrop,
    stopWaitingForUpload
  }
}
