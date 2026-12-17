// 自由工作台底部统一发送栏（设计文档 2.5，对照原型 proto-01/04）
//
// 复用决策（汇报用）：ControlBar 本体与 MainPage 槽位深度耦合——
// activeModels 全局锁、textInserted 两段式（先插入再确认发送）、slot-${index} 寻址，
// 与 free 模式「统一输入栏作为唯一草稿态、一次发送、零锁定」的契约正面冲突，
// 参数化改造需要侵入 ControlBar 全部状态机并连带 MainPage 回归面。
// 因此本组件为 free 专用实现，复用其可拆离的原语：
// 上传文件管线（createTempUploadFile/readClipboardImage/cleanupUploadTemp）、
// DR 的平台能力开关（ref.enableDeepResearch 等）、通知条与拖拽视觉模式。
// AI 生图不走 DOM 开关，与 ControlBar 4ad3e2f5 重构后的契约一致：
// 纯本地状态，发送时在用户提示词前注入生图前缀，由模型自行触发生图能力。
//
// 关键行为：
// - 显隐：布局 showUnifiedBar 且 ai 面板 ≥ 2；折叠后贴窗口下边缘成倒刘海（附直接关闭）；
// - 目标芯片含同模型序号（#1/#2），强制最少保留 2 个选中（store.toggleSyncTarget 拦截）；
// - 统一输入栏是唯一草稿态：取消勾选芯片不清空输入、不反锁编辑（3.2(3) 修复项）；
// - 一次发送：Enter 直接群发，不存在 textInserted 反锁两段式。
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  useFreeWorkbenchStore,
  selectOrderedPanes
} from '../../../store/freeWorkbenchStore'
import { useMarkdownBlockDrag, peekMarkdownBlockDrag } from '../../workbench/markdown/blockDragState'
import { useAppStore, DEEP_RESEARCH_SUPPORTED_MODEL_IDS } from '../../../store/appStore'
import type { FreeAiPaneState } from '../../../../../shared/types/freeWorkbench'
import { computeFreeDisplayLabels } from '../../../../../shared/utils/freeUnifiedHistory'
import type { FileUploadData } from '../../../../../shared/utils/webviewScripts'
import type { WebviewCardRef } from '../../WebviewCard'
import { AppIcon } from '../../icons/AppIcon'
import ConfirmModal from '../../ConfirmModal'

interface UnifiedTarget {
  paneId: string
  modelId: string
  modelName: string
  logo: string
  displayLabel: string
  checked: boolean
}

interface Notification {
  type: 'success' | 'error' | 'info'
  message: string
}

/** 收集布局内全部 ai 面板（树序）并生成芯片元数据（含同模型序号） */
function useUnifiedTargets(): { all: UnifiedTarget[]; checked: UnifiedTarget[] } {
  const layout = useFreeWorkbenchStore((s) => s.layout)
  const panes = useFreeWorkbenchStore((s) => s.panes)
  const syncExcluded = useFreeWorkbenchStore((s) => s.syncExcludedPaneIds)
  const models = useAppStore((s) => s.models)
  return useMemo(() => {
    const aiPanes = selectOrderedPanes({ layout, panes }).filter(
      (p): p is FreeAiPaneState => p.type === 'ai'
    )
    const labels = computeFreeDisplayLabels(
      aiPanes.map((p) => ({
        paneId: p.id,
        baseLabel: models.find((m) => m.id === p.modelId)?.name || p.modelId
      }))
    )
    const excluded = new Set(syncExcluded)
    const all = aiPanes.map((pane) => {
      const model = models.find((m) => m.id === pane.modelId)
      return {
        paneId: pane.id,
        modelId: pane.modelId,
        modelName: model?.name || pane.modelId,
        logo: model?.logo || '',
        displayLabel: labels.get(pane.id) || model?.name || pane.modelId,
        checked: !excluded.has(pane.id)
      }
    })
    return { all, checked: all.filter((t) => t.checked) }
  }, [layout, panes, syncExcluded, models])
}

function FreeUnifiedBar(): JSX.Element | null {
  const unifiedBarVisible = useFreeWorkbenchStore((s) => s.unifiedBarVisible)
  const unifiedBarCollapsed = useFreeWorkbenchStore((s) => s.unifiedBarCollapsed)
  const setUnifiedBarVisible = useFreeWorkbenchStore((s) => s.setUnifiedBarVisible)
  const setUnifiedBarCollapsed = useFreeWorkbenchStore((s) => s.setUnifiedBarCollapsed)
  const toggleSyncTarget = useFreeWorkbenchStore((s) => s.toggleSyncTarget)
  const setHoveredPane = useFreeWorkbenchStore((s) => s.setHoveredPane)
  const unifiedDraft = useFreeWorkbenchStore((s) => s.unifiedDraft)
  const setUnifiedDraft = useFreeWorkbenchStore((s) => s.setUnifiedDraft)
  const flashUnifiedBar = useFreeWorkbenchStore((s) => s.flashUnifiedBar)

  const { all: allTargets, checked: checkedTargets } = useUnifiedTargets()

  const [isImageGen, setIsImageGen] = useState(false)
  const [isDeepResearch, setIsDeepResearch] = useState(false)
  const [isBusy, setIsBusy] = useState(false)
  const [isSending, setIsSending] = useState(false)
  const [isDownloadingImages, setIsDownloadingImages] = useState(false)
  const [notification, setNotification] = useState<Notification | null>(null)
  const [isFileDragOver, setIsFileDragOver] = useState(false)
  const [confirmNewChat, setConfirmNewChat] = useState(false)
  const [isTogglingMode, setIsTogglingMode] = useState<'research' | null>(null)
  const dragCounterRef = useRef(0)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // markdown 块拖拽激活态（编辑器侧菜单 chip 起拖）：dragover 阶段
  // dataTransfer.types 在 protected mode 下不可靠（实证出现过空数组），
  // 模块级共享内存是唯一同步可信的判别通道。
  const markdownBlockDrag = useMarkdownBlockDrag()
  const markdownBlockDragRef = useRef(markdownBlockDrag)
  markdownBlockDragRef.current = markdownBlockDrag
  const isComposingRef = useRef(false)
  const notificationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showNotification = useCallback((type: Notification['type'], message: string, autoHide = 4000): void => {
    if (notificationTimerRef.current) clearTimeout(notificationTimerRef.current)
    setNotification({ type, message })
    if (autoHide > 0) {
      notificationTimerRef.current = setTimeout(() => {
        setNotification(null)
        notificationTimerRef.current = null
      }, autoHide)
    }
  }, [])

  // 输入框自动高度（原型 autoGrowUnifiedInput：上限 ~88px）
  const autoGrow = useCallback((): void => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 88)}px`
  }, [])
  useEffect(() => {
    autoGrow()
  }, [unifiedDraft, autoGrow])

  const activeCount = checkedTargets.length
  const atMinLimit = activeCount <= 2
  const canSend = activeCount >= 2

  /** 对已勾选面板逐个执行能力开关（DR），返回汇总通知 */
  const forEachCheckedRef = useCallback(
    async (
      fn: (ref: WebviewCardRef, target: UnifiedTarget) => Promise<{ success: boolean; error?: string }>,
      supported: (target: UnifiedTarget) => boolean
    ): Promise<{ successCount: number; failCount: number; skippedCount: number }> => {
      let successCount = 0
      let failCount = 0
      let skippedCount = 0
      await Promise.all(
        checkedTargets.map(async (target) => {
          if (!supported(target)) {
            skippedCount += 1
            return
          }
          const ref = useAppStore.getState().webviewRefs.get(target.paneId)
          if (!ref) {
            failCount += 1
            return
          }
          try {
            const result = await fn(ref, target)
            if (result.success) successCount += 1
            else failCount += 1
          } catch {
            failCount += 1
          }
        })
      )
      return { successCount, failCount, skippedCount }
    },
    [checkedTargets]
  )

  // AI 生图走提示词注入（发送时 handleSend 加前缀），开关只翻本地状态、
  // 不做页面 DOM 操作——DOM 点击在 ControlBar 4ad3e2f5 起即被弃用，重构自由工作台时误带回。
  const handleToggleImageGen = useCallback((): void => {
    if (isTogglingMode) return
    if (isImageGen) {
      setIsImageGen(false)
      showNotification('info', '已关闭 AI 生图模式')
      return
    }
    // 互斥逻辑：深度研究开启时先关闭（DR 仍需 DOM 开关，尽力恢复各面板）
    if (isDeepResearch) {
      setIsDeepResearch(false)
      void forEachCheckedRef(
        (ref) => ref.disableDeepResearch(),
        (t) => DEEP_RESEARCH_SUPPORTED_MODEL_IDS.has(t.modelId)
      )
    }
    setIsImageGen(true)
    showNotification('success', '已启用 AI 生图模式（提示词自动增强）')
  }, [isImageGen, isDeepResearch, isTogglingMode, forEachCheckedRef, showNotification])

  const handleToggleDeepResearch = useCallback(async (): Promise<void> => {
    if (isTogglingMode) return
    setIsTogglingMode('research')
    try {
      if (isDeepResearch) {
        const summary = await forEachCheckedRef(
          (ref) => ref.disableDeepResearch(),
          (t) => DEEP_RESEARCH_SUPPORTED_MODEL_IDS.has(t.modelId)
        )
        setIsDeepResearch(false)
        showNotification(
          summary.successCount > 0 ? 'success' : 'info',
          summary.successCount > 0 ? `已在 ${summary.successCount} 个面板关闭深度研究` : '未检测到取消按钮，已手动关闭'
        )
        return
      }
      // 互斥逻辑：AI 生图是纯本地状态，直接关闭即可，无页面状态需恢复
      if (isImageGen) {
        setIsImageGen(false)
      }
      const summary = await forEachCheckedRef(
        (ref) => ref.enableDeepResearch(),
        (t) => DEEP_RESEARCH_SUPPORTED_MODEL_IDS.has(t.modelId)
      )
      if (summary.successCount > 0) {
        setIsDeepResearch(true)
        showNotification('success', `已在 ${summary.successCount} 个面板启用深度研究`)
      } else {
        showNotification('info', summary.skippedCount > 0 ? '当前已选模型不支持深度研究' : '未能自动开启深度研究，请手动操作')
      }
    } finally {
      setIsTogglingMode(null)
    }
  }, [isDeepResearch, isImageGen, isTogglingMode, forEachCheckedRef, showNotification])

  const handleSend = useCallback(async (): Promise<void> => {
    const text = unifiedDraft.trim()
    if (!text || isSending || !canSend) return
    let message = text
    if (isImageGen) {
      message = `请严格按照以下要求生成一张或多张高质量图片：\n\n${message}`
    }
    setIsSending(true)
    try {
      const results = await useAppStore.getState().sendFreeUnified({
        message,
        targets: checkedTargets.map((t) => ({
          paneId: t.paneId,
          modelId: t.modelId,
          displayLabel: t.displayLabel
        }))
      })
      const successCount = results.filter((r) => r.success).length
      const failCount = results.length - successCount
      if (successCount > 0) {
        setUnifiedDraft('')
      }
      if (failCount === 0) {
        showNotification('success', `消息已发送到 ${successCount} 个网页 AI 面板`)
      } else if (successCount === 0) {
        showNotification('error', '所有面板发送失败')
      } else {
        const failed = results
          .filter((r) => !r.success)
          .map((r) => checkedTargets.find((t) => t.paneId === r.paneId)?.displayLabel || r.modelId)
          .join(', ')
        showNotification('info', `${successCount} 个成功，${failCount} 个失败 (${failed})`)
      }
    } finally {
      setIsSending(false)
      textareaRef.current?.focus()
    }
  }, [unifiedDraft, isSending, canSend, isImageGen, checkedTargets, setUnifiedDraft, showNotification])

  // 一键下载所有 AI 面板生图：dryRun 收集 wcId → 主进程建批量下载上下文并只选一次目录 →
  // 真点击各平台下载按钮 → wait 等原生下载回执。ctx 必须先于点击建立，否则 will-download
  // 早于 ctx 触发会弹系统保存框。
  const handleDownloadAllImages = useCallback(async (): Promise<void> => {
    if (isDownloadingImages || allTargets.length === 0) return
    setIsDownloadingImages(true)
    showNotification('info', '请选择生图保存目录…', 0)
    try {
      const readiness = await Promise.all(
        allTargets.map(async (target) => {
          const ref = useAppStore.getState().webviewRefs.get(target.paneId)
          if (!ref) return { ...target, wcId: null, clicked: 0, error: 'Webview 未注册' }
          try {
            const result = await ref.clickDownloadButtons(true)
            return { ...target, ...result }
          } catch (error) {
            return { ...target, wcId: null, clicked: 0, error: String(error) }
          }
        })
      )
      const items = readiness
        .filter((r) => r.clicked > 0 && r.wcId != null)
        .map((r) => ({
          paneId: r.paneId,
          modelId: r.displayLabel || r.modelId,
          wcId: r.wcId as number,
          clicked: r.clicked
        }))
      const noImageCount = readiness.length - items.length
      if (items.length === 0) {
        showNotification('info', '未检测到可下载的生图（或该平台未配置下载链路）')
        return
      }
      const prep = await window.api?.triggerNativeDownloads?.({
        items: items.map(({ modelId, wcId, clicked }) => ({ modelId, wcId, clicked }))
      })
      if (!prep?.success) {
        if (prep?.error === '用户取消') {
          showNotification('info', '已取消下载', 3000)
        } else {
          showNotification('error', prep?.error || '下载失败')
        }
        return
      }
      showNotification('info', '正在下载各面板生图…', 0)
      const wcIds = prep.data?.wcIds ?? []
      const clicked = await Promise.all(
        items.map(async (item) => {
          const ref = useAppStore.getState().webviewRefs.get(item.paneId)
          if (!ref) return { wcId: item.wcId, modelId: item.modelId, clicked: 0, error: 'Webview 未注册' }
          try {
            const result = await ref.clickDownloadButtons(false)
            return { wcId: item.wcId, modelId: item.modelId, clicked: result.clicked, error: result.error }
          } catch (error) {
            return { wcId: item.wcId, modelId: item.modelId, clicked: 0, error: String(error) }
          }
        })
      )
      // 只等待真正点中了下载按钮的面板，避免空面板把 30s 超时时间耗满。
      const pendingWcIds = new Set(clicked.filter((r) => r.clicked > 0).map((r) => r.wcId))
      const waitWcIds = wcIds.filter((wcId) => pendingWcIds.has(wcId))
      if (waitWcIds.length === 0) {
        const missHint = clicked
          .filter((r) => r.clicked === 0)
          .map((r) => `${r.modelId}: ${r.error || '未触发下载'}`)
          .join('；')
        showNotification('info', `未检测到可下载的生图${missHint ? `（${missHint}）` : ''}`, 6000)
        return
      }
      const res = await window.api?.waitNativeDownloads?.({ wcIds: waitWcIds })
      if (!res?.success) {
        showNotification('error', res?.error || '下载失败')
        return
      }
      const saved = (res.data?.perModel ?? []).reduce((s, p) => s + p.saved, 0)
      const failed = (res.data?.perModel ?? []).reduce((s, p) => s + p.failed, 0)
      const errList = (res.data?.perModel ?? []).flatMap((p) => (p.errors ?? []).map((e) => `${p.modelId}: ${e}`)).filter(Boolean)
      const errHint = errList.length ? `（${errList.slice(0, 2).join('；')}${errList.length > 2 ? ` 等${errList.length}条` : ''}）` : ''
      const allSucceeded = saved > 0 && failed === 0 && noImageCount === 0
      showNotification(
        allSucceeded ? 'success' : 'info',
        `已下载 ${saved} 张${failed ? `，失败 ${failed} 张` : ''}${noImageCount ? `，${noImageCount} 个窗口未触发` : ''}${errHint}`,
        8000
      )
    } catch (error) {
      showNotification('error', `下载异常: ${String(error)}`)
    } finally {
      setIsDownloadingImages(false)
    }
  }, [allTargets, isDownloadingImages, showNotification])

  // 开启新对话：全量冲刷在途监控 → 归零会话锚点 → 已选面板各自回初始页（3.2(3) Auto-Fork）
  const executeNewChat = useCallback(async (): Promise<void> => {
    setIsBusy(true)
    try {
      await useAppStore.getState().resetFreeConversation()
      setIsDeepResearch(false)
      setIsImageGen(false)
      const results = await Promise.all(
        checkedTargets.map(async (target) => {
          const ref = useAppStore.getState().webviewRefs.get(target.paneId)
          if (!ref) return { success: false }
          try {
            return await ref.resetToInitial()
          } catch {
            return { success: false }
          }
        })
      )
      const successCount = results.filter((r) => r.success).length
      showNotification(
        successCount > 0 ? 'success' : 'info',
        successCount > 0
          ? `已为 ${successCount} 个面板开启新对话`
          : '面板尚未加载完成，下次发送将开启新会话'
      )
    } finally {
      setIsBusy(false)
    }
  }, [checkedTargets, showNotification])

  const handleNewChatClick = useCallback((): void => {
    // 有进行中的统一会话时确认（原型：有消息才弹确认）；锚点为空说明无统一轮次，直接执行
    if (useAppStore.getState().freeSessionId) {
      setConfirmNewChat(true)
    } else {
      void executeNewChat()
    }
  }, [executeNewChat])

  // 生成总结：实时抓取优先，本地历史快照兜底（与 MainPage 三层兜底同语义，键为 paneId）
  const handleGenerateSummary = useCallback(async (): Promise<void> => {
    if (!canSend) return
    showNotification('info', '正在爬取面板回复...', 0)
    try {
      const live = await useAppStore.getState().getFreeResponses(
        checkedTargets.map((t) => ({ paneId: t.paneId, modelId: t.modelId })),
        { timeoutMs: 10000 }
      )
      const responses: Record<string, string> = { ...live }
      const snapshotPaneIds: string[] = []
      const appStore = useAppStore.getState()
      const sessionId = appStore.freeSessionId
      const historyItem = sessionId ? appStore.history.find((h) => h.id === sessionId) : undefined
      const lastTurn = historyItem?.turns?.[historyItem.turns.length - 1]
      for (const target of checkedTargets) {
        if (responses[target.paneId]?.trim()) continue
        const snapshotText = lastTurn?.responsesByPane?.[target.paneId]?.trim()
        if (snapshotText) {
          responses[target.paneId] = snapshotText
          snapshotPaneIds.push(target.paneId)
        }
      }
      const paneMeta: Record<string, { modelId: string; displayLabel: string }> = {}
      for (const target of checkedTargets) {
        paneMeta[target.paneId] = { modelId: target.modelId, displayLabel: target.displayLabel }
      }
      const count = Object.keys(responses).length
      appStore.setPendingSummarySession({
        modelResponses: responses,
        urls: historyItem?.urls,
        sourceHistoryId: historyItem?.id,
        timestamp: Date.now(),
        snapshotModelIds: snapshotPaneIds,
        paneMeta
      })
      showNotification(
        count > 0 ? 'success' : 'error',
        count > 0 ? `成功获取 ${count} 个面板的回复` : '未获取到有效的面板回复'
      )
      window.setTimeout(() => {
        useAppStore.getState().setCurrentPage('summary')
      }, 450)
    } catch (error) {
      console.error('[FreeUnifiedBar] 生成总结抓取失败:', error)
      showNotification('error', '爬取面板回复失败')
    }
  }, [canSend, checkedTargets, showNotification])

  // 文件上传：复用 ControlBar 同款管线，按 paneId 逐个面板上传
  const uploadToCheckedPanes = useCallback(
    async (fileData: FileUploadData): Promise<void> => {
      let successCount = 0
      let failCount = 0
      const failedNames: string[] = []
      await Promise.all(
        checkedTargets.map(async (target) => {
          const ref = useAppStore.getState().webviewRefs.get(target.paneId)
          if (!ref) {
            failCount += 1
            failedNames.push(target.displayLabel)
            return
          }
          try {
            const result = await ref.uploadFile(fileData)
            if (result.success) successCount += 1
            else {
              failCount += 1
              failedNames.push(target.displayLabel)
            }
          } catch {
            failCount += 1
            failedNames.push(target.displayLabel)
          }
        })
      )
      if (failCount === 0) showNotification('success', `文件已上传到 ${successCount} 个面板`)
      else if (successCount === 0) showNotification('error', '所有面板上传失败')
      else showNotification('info', `${successCount} 个成功，${failCount} 个失败 (${failedNames.join(', ')})`)
    },
    [checkedTargets, showNotification]
  )

  const handleFileSelect = useCallback(async (): Promise<void> => {
    if (!window.api?.selectFile || !window.api?.getFileInfo) {
      showNotification('error', 'API 不可用')
      return
    }
    const filePath = await window.api.selectFile()
    if (!filePath) return
    const infoResult = await window.api.getFileInfo(filePath)
    if (!infoResult.success || !infoResult.data) {
      showNotification('error', `获取文件信息失败: ${infoResult.error}`)
      return
    }
    showNotification('info', `正在上传 ${infoResult.data.fileName} 到已选面板...`)
    await uploadToCheckedPanes(infoResult.data)
  }, [showNotification, uploadToCheckedPanes])

  const hasFileInDragEvent = (event: DragEvent): boolean => {
    const types = Array.from(event.dataTransfer?.types || [])
    if (types.includes('Files')) return true
    const items = Array.from(event.dataTransfer?.items || [])
    return items.some((item) => item.kind === 'file')
  }

  const handleFileDrop = useCallback(
    async (event: DragEvent): Promise<void> => {
      // 无文件的 drop（纯文本/编辑器块拖拽）不得拦截：preventDefault 会连
      // 原生文本插入一并取消，textarea 的浏览器默认拖放行为才是正确语义；
      // markdown 块拖拽在 onDrop 分叉中先行消费，不会到达这里。
      const files = Array.from(event.dataTransfer?.files || [])
      if (files.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      dragCounterRef.current = 0
      setIsFileDragOver(false)
      if (!window.api?.createTempUploadFile || !window.api?.cleanupUploadTemp) {
        showNotification('error', 'API 不可用')
        return
      }
      if (files.length > 1) showNotification('info', `检测到 ${files.length} 个文件，将上传第 1 个`)
      const file = files[0]
      let fileData: NonNullable<Awaited<ReturnType<typeof window.api.createTempUploadFile>>['data']>
      try {
        const fileBuffer = await file.arrayBuffer()
        const tempResult = await window.api.createTempUploadFile({
          fileName: file.name,
          mimeType: file.type || undefined,
          data: fileBuffer
        })
        if (!tempResult.success || !tempResult.data) {
          showNotification('error', `准备拖拽文件失败: ${tempResult.error || '未知错误'}`)
          return
        }
        fileData = tempResult.data
      } catch (error) {
        showNotification('error', `读取拖拽文件失败: ${String(error)}`)
        return
      }
      showNotification('info', `正在上传 ${fileData.fileName} 到已选面板...`)
      try {
        await uploadToCheckedPanes(fileData)
      } finally {
        await window.api.cleanupUploadTemp(fileData.filePath)
      }
    },
    [showNotification, uploadToCheckedPanes]
  )

  // 剪贴板图片粘贴上传（与 ControlBar 同语义）
  useEffect(() => {
    const handlePaste = async (event: ClipboardEvent): Promise<void> => {
      const active = document.activeElement
      if (active !== textareaRef.current) return
      const clipboardData = event.clipboardData
      if (!clipboardData) return
      const items = Array.from(clipboardData.items)
      const imageItem = items.find((item) => item.type.startsWith('image/'))
      if (!imageItem) return
      event.preventDefault()
      if (!window.api?.readClipboardImage) return
      showNotification('info', '正在读取剪贴板图片...')
      const result = await window.api.readClipboardImage()
      if (!result.success || !result.data) {
        showNotification('error', `读取剪贴板图片失败: ${result.error}`)
        return
      }
      const fileData = result.data
      try {
        await uploadToCheckedPanes(fileData)
      } finally {
        if (fileData.filePath) window.api?.cleanupPasteTemp?.(fileData.filePath)
      }
    }
    window.addEventListener('paste', handlePaste)
    return () => window.removeEventListener('paste', handlePaste)
  }, [showNotification, uploadToCheckedPanes])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isComposingRef.current) return
    // 一次发送（无 textInserted 两段式）：Enter 直接群发，Shift+Enter 换行
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void handleSend()
    }
  }

  // 显隐条件（2.5）：布局启用统一发送栏 且 ai 面板数 ≥ 2
  if (!unifiedBarVisible || allTargets.length < 2) return null

  // 折叠态：贴主窗口下边缘的倒刘海小拉手（附直接关闭按钮）
  if (unifiedBarCollapsed) {
    return (
      <div className="group fixed bottom-0 left-1/2 -translate-x-1/2 z-30 h-[22px] pl-3.5 pr-2 rounded-t-xl rounded-b-none border border-b-0 border-white/90 bg-white/85 dark:border-white/10 dark:bg-gray-800/85 backdrop-blur-xl shadow-soft flex items-center gap-2 text-[11px] font-medium text-gray-600 dark:text-gray-300">
        <button
          type="button"
          onClick={() => setUnifiedBarCollapsed(false)}
          className="flex items-center gap-1.5 hover:text-primary transition-colors"
          title="展开统一发送栏"
        >
          <AppIcon name="expand_less" size={13} />
          <span>统一发送</span>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            setUnifiedBarVisible(false)
            setUnifiedBarCollapsed(false)
          }}
          title="关闭统一发送栏"
          className="w-4 h-4 rounded-full flex items-center justify-center text-gray-400 hover:text-rose-600 hover:bg-rose-50 dark:text-gray-500 dark:hover:text-rose-300 dark:hover:bg-rose-500/15 transition-colors"
        >
          <AppIcon name="close" size={10} />
        </button>
      </div>
    )
  }

  return (
    <footer className="free-unified-bar relative z-30 mx-auto w-full max-w-6xl px-3 pt-0 pb-2 flex items-center gap-3.5 shrink-0">
      {/* 左侧控制组：折叠控件（位于 AI 生图正前方） + AI 生图 + 深度研究 + 开启新对话 */}
      <div className="free-unified-actions flex items-center gap-3.5 shrink-0">
        <div className="flex flex-col items-center gap-1">
          <div className="flex items-center gap-0.5 h-9 px-1 rounded-full glass-panel shadow-soft">
            <button
              type="button"
              onClick={() => setUnifiedBarCollapsed(true)}
              title="收起为底边栏"
              className="w-7 h-7 rounded-full flex items-center justify-center text-gray-500 hover:text-primary hover:bg-white/75 dark:text-gray-400 dark:hover:bg-white/10 transition-colors"
            >
              <AppIcon name="expand_more" size={15} />
            </button>
            <button
              type="button"
              onClick={() => {
                setUnifiedBarVisible(false)
                setUnifiedBarCollapsed(false)
              }}
              title="关闭统一发送栏"
              className="w-7 h-7 rounded-full flex items-center justify-center text-gray-400 hover:text-rose-600 hover:bg-rose-50 dark:text-gray-500 dark:hover:text-rose-300 dark:hover:bg-rose-500/15 transition-colors"
            >
              <AppIcon name="close" size={12} />
            </button>
          </div>
          <span className="free-action-label text-[11px] font-medium text-gray-400 dark:text-gray-500">收起</span>
        </div>

        <button
          type="button"
          onClick={handleToggleImageGen}
          disabled={isTogglingMode !== null}
          className={`flex flex-col items-center gap-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
            isImageGen ? 'text-primary' : 'text-gray-500 dark:text-gray-400 hover:text-primary'
          }`}
        >
          <span
            className={`w-9 h-9 rounded-full flex items-center justify-center border shadow-soft transition-all ${
              isImageGen ? 'bg-blue-50/90 border-blue-200 text-primary dark:bg-blue-400/15 dark:border-blue-400/35' : 'glass-panel border-transparent'
            }`}
          >
            <AppIcon name="image" size={18} />
          </span>
          <span className="free-action-label">AI 生图</span>
        </button>

        <button
          type="button"
          onClick={() => void handleToggleDeepResearch()}
          disabled={isTogglingMode !== null}
          className={`flex flex-col items-center gap-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
            isDeepResearch ? 'text-primary' : 'text-gray-500 dark:text-gray-400 hover:text-primary'
          }`}
        >
          <span
            className={`w-9 h-9 rounded-full flex items-center justify-center border shadow-soft transition-all ${
              isDeepResearch ? 'bg-blue-50/90 border-blue-200 text-primary dark:bg-blue-400/15 dark:border-blue-400/35' : 'glass-panel border-transparent'
            }`}
          >
            <AppIcon name={isTogglingMode === 'research' ? 'sync' : 'biotech'} size={18} className={isTogglingMode === 'research' ? 'animate-spin' : ''} />
          </span>
          <span className="free-action-label">深度研究</span>
        </button>

        <button
          type="button"
          onClick={handleNewChatClick}
          disabled={isBusy}
          className="flex flex-col items-center gap-1 text-[11px] font-medium text-gray-500 dark:text-gray-400 hover:text-primary transition-colors disabled:opacity-50"
        >
          <span className="w-9 h-9 rounded-full glass-panel border border-transparent hover:border-blue-200 dark:hover:border-blue-400/40 shadow-soft flex items-center justify-center transition-all">
            <AppIcon name={isBusy ? 'sync' : 'add'} size={18} className={isBusy ? 'animate-spin' : ''} />
          </span>
          <span className="free-action-label">开启新对话</span>
        </button>
      </div>

      {/* 中间统一输入胶囊（目标芯片至少选中 2 个） */}
      <div
        className={`relative flex-1 min-w-0 rounded-[22px] bg-white/85 dark:bg-gray-800/85 backdrop-blur-xl border px-3.5 py-2.5 flex flex-col gap-2 transition-all ${
          flashUnifiedBar
            ? 'border-primary ring-2 ring-primary/45 shadow-float'
            : isFileDragOver
              ? 'border-primary/70 ring-2 ring-primary/30 bg-blue-50/50 dark:border-blue-400/50 dark:bg-blue-400/10'
              : 'border-white/90 dark:border-white/10 shadow-float'
        }`}
        onDragEnter={(event) => {
          if (!hasFileInDragEvent(event)) return
          event.preventDefault()
          event.stopPropagation()
          dragCounterRef.current += 1
          setIsFileDragOver(true)
        }}
        onDragOver={(event) => {
          // markdown 块拖拽：显式接受 copy。从 contenteditable 源拖出的 drag 默认
          // dropEffect 是 'move'，跨控件 move 在 Chromium 下被视为无效操作，
          // drop 根本不会派发（最小复现实证）；preventDefault + copy 是 drop
          // 能到达的必要条件。判别用模块级共享内存而非 dataTransfer.types——
          // protected mode 下 types 实证不可靠。纯文本拖拽不走此分支：
          // textarea 原生插入不需要任何干预，preventDefault 反而会取消它。
          if (!hasFileInDragEvent(event)) {
            if (markdownBlockDragRef.current) {
              event.preventDefault()
              try {
                event.dataTransfer.dropEffect = 'copy'
              } catch {
                // dataTransfer 只读时降级
              }
            }
            return
          }
          event.preventDefault()
          event.stopPropagation()
          setIsFileDragOver(true)
        }}
        onDragLeave={(event) => {
          if (!hasFileInDragEvent(event)) return
          event.preventDefault()
          event.stopPropagation()
          dragCounterRef.current -= 1
          if (dragCounterRef.current <= 0) {
            dragCounterRef.current = 0
            setIsFileDragOver(false)
          }
        }}
        onDrop={(event) => {
          // markdown 块拖拽分叉：确定性注入草稿末尾（不覆盖既有内容，
          // 语义与 AI/Agent 注入一致——只填入不发送）。不依赖浏览器原生
          // textarea 插入——其对 effectAllowed=copyMove 的 contenteditable
          // 源拖拽在 Chromium 下派发行为不可靠（实证系列见 blockDragState）。
          const drag = markdownBlockDragRef.current ?? peekMarkdownBlockDrag()
          if (drag?.text) {
            event.preventDefault()
            event.stopPropagation()
            const current = useFreeWorkbenchStore.getState().unifiedDraft
            const sep = !current ? '' : current.endsWith('\n\n') ? '' : current.endsWith('\n') ? '\n' : '\n\n'
            setUnifiedDraft(current + sep + drag.text)
            textareaRef.current?.focus()
            return
          }
          void handleFileDrop(event)
        }}
      >
        {/* 通知弹层：输入胶囊上方居中 */}
        {notification && (
          <div
            className={`absolute bottom-full left-1/2 -translate-x-1/2 mb-3 px-4 py-2.5 rounded-xl text-sm font-medium flex items-center gap-2 shadow-float z-50 notification-popup backdrop-blur-md ${
              notification.type === 'success'
                ? 'bg-white/90 dark:bg-gray-800/95 border border-green-200 dark:border-green-400/30 text-green-700 dark:text-green-300'
                : notification.type === 'error'
                  ? 'bg-white/90 dark:bg-gray-800/95 border border-red-200 dark:border-red-400/30 text-red-700 dark:text-red-300'
                  : 'bg-white/90 dark:bg-gray-800/95 border border-blue-200 dark:border-blue-400/30 text-blue-700 dark:text-blue-300'
            }`}
          >
            <AppIcon
              name={notification.type === 'success' ? 'check_circle' : notification.type === 'error' ? 'error' : 'info'}
              size={16}
              className={notification.type === 'success' ? 'text-green-500' : notification.type === 'error' ? 'text-red-500' : 'text-blue-500'}
            />
            <span className="whitespace-nowrap">{notification.message}</span>
          </div>
        )}

        {/* 目标芯片栏：全部 ai 面板，强制最少 2 选中；窄窗下单行横滑 + N/M 已选摘要（第五章 Layer 3） */}
        <div className="free-chip-row flex items-center gap-1.5 flex-wrap min-w-0 relative">
          <span className="free-chip-summary hidden shrink-0 text-[11px] font-medium text-primary whitespace-nowrap">
            {activeCount}/{allTargets.length} 已选
          </span>
          {allTargets.map((target) => {
            const locked = target.checked && atMinLimit
            return (
              <button
                key={target.paneId}
                type="button"
                onMouseEnter={() => setHoveredPane(target.paneId)}
                onMouseLeave={() => setHoveredPane(null)}
                onClick={() => toggleSyncTarget(target.paneId)}
                title={locked ? '统一发送至少需选中 2 个网页 AI 面板' : target.checked ? '点击取消该面板的统一发送' : '点击恢复该面板的统一发送'}
                className={`h-5 pl-1 pr-2 rounded-full flex items-center gap-1 text-[11px] font-medium border transition-all ${
                  target.checked
                    ? `bg-blue-50/90 border-blue-200 text-primary dark:bg-blue-400/15 dark:border-blue-400/35 ${locked ? 'cursor-default' : ''}`
                    : 'bg-gray-100/80 border-transparent text-gray-400 dark:bg-white/10 dark:text-gray-500 line-through'
                }`}
              >
                {target.logo ? (
                  <img src={target.logo} alt="" className="w-3.5 h-3.5 rounded-[3px] object-contain shrink-0" />
                ) : (
                  <span className="w-3.5 h-3.5 rounded-[3px] bg-gray-200 dark:bg-white/15 shrink-0" />
                )}
                <span>{target.displayLabel}</span>
              </button>
            )
          })}
        </div>

        <div className="flex items-end gap-2.5 relative">
          <button
            type="button"
            onClick={() => void handleFileSelect()}
            title="上传文件"
            className="mb-1 text-gray-400 dark:text-gray-500 hover:text-primary transition-colors shrink-0"
          >
            <AppIcon name="attachment" size={18} className="-rotate-45" />
          </button>
          <textarea
            ref={textareaRef}
            id="free-unified-input"
            rows={1}
            value={unifiedDraft}
            onChange={(e) => {
              // 统一输入栏是唯一草稿态：无任何反锁（3.2(3) 修复项）
              setUnifiedDraft(e.target.value)
            }}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              isComposingRef.current = true
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false
            }}
            placeholder={`向已选 ${activeCount} 个网页 AI 面板统一发送消息...`}
            className="flex-1 min-w-0 max-h-24 resize-none bg-transparent text-[13.5px] leading-[1.45] py-1 text-gray-800 dark:text-gray-100 placeholder:text-gray-400 dark:placeholder:text-gray-500 focus:outline-none overflow-y-auto"
          />
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={!canSend || !unifiedDraft.trim() || isSending}
            title={canSend ? '发送到已选面板' : '至少选中 2 个网页 AI 面板'}
            className="w-8 h-8 rounded-full bg-primary-fill text-white flex items-center justify-center hover:opacity-90 disabled:opacity-35 transition-opacity shrink-0"
          >
            <AppIcon name={isSending ? 'hourglass_empty' : 'arrow_upward'} size={16} />
          </button>
        </div>
      </div>

      {/* 右侧主操作：生图模式下切换为统一下载，否则生成总结 */}
      <button
        type="button"
        onClick={() => void (isImageGen ? handleDownloadAllImages() : handleGenerateSummary())}
        disabled={isImageGen ? isDownloadingImages : !canSend}
        title={isImageGen ? '下载所有面板的生图到同一目录' : undefined}
        className="h-10 px-4 rounded-[20px] bg-primary-fill text-white text-[13px] font-semibold shadow-soft hover:opacity-90 disabled:opacity-40 flex items-center gap-1.5 shrink-0 transition-opacity"
      >
        <AppIcon
          name={isImageGen ? (isDownloadingImages ? 'hourglass_empty' : 'download') : 'auto_awesome'}
          size={16}
        />
        <span>{isImageGen ? (isDownloadingImages ? '下载中...' : '一键下载') : '生成总结'}</span>
      </button>

      {confirmNewChat && (
        <ConfirmModal
          isOpen={true}
          title="开启新对话"
          message={`确定结束当前统一会话并为已选 ${activeCount} 个网页 AI 面板开启新对话吗？进行中的回复会先保存到历史记录。`}
          confirmText="确认开启"
          onCancel={() => setConfirmNewChat(false)}
          onConfirm={() => {
            setConfirmNewChat(false)
            void executeNewChat()
          }}
        />
      )}
    </footer>
  )
}

export default FreeUnifiedBar
