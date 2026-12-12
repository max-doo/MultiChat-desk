import { memo, useRef, useEffect, useState, useMemo, useCallback, type ReactNode } from 'react'
import { useAppStore } from '../../store/appStore'
import { useWorkbenchStore, type KbPanelInstance } from '../../store/workbenchStore'
import { markKbPanelHot, unmarkKbPanelHot } from './kbGovernorBridge'
import {
  WORKBENCH_ASK_WEBVIEW_EVENT,
  registerSidebarWcId,
  unregisterSidebarWcId,
  type WorkbenchAskWebviewDetail
} from './workbenchAiEvents'
import { useMarkdownBlockDrag } from './markdown/blockDragState'
import { useWebAiLifecycle } from './web-ai/useWebAiLifecycle'
import { useWebAiAttachments, type WebAiAttachmentFileOps, type WebAiUploadLock } from './web-ai/useWebAiAttachments'
import { useWorkbenchReplyBridge } from './web-ai/workbenchReplyBridge'
import { truncateToastMessage, type WebAiToastState } from './web-ai/webAiToast'
import WebAiPanelContent from './web-ai/WebAiPanelContent'

interface WorkbenchAiSidebarProps {
  isActive?: boolean
  /** 面板实例：平台在创建时绑定不可切换（换平台=新开实例）；
   *  事件路由目标、webviewInstanceId、Agent 会话归属全部由 panel.id 派生 */
  panel: KbPanelInstance
  /** 面板可见性（位置态派生）：替代旧 sidebarOpen×slotType 判定——
   *  面板永不卸载，可见性只驱动 hibernate 成本治理 */
  visible?: boolean
  /** 头部左侧注入位（主栏=类型徽章，位于平台切换下拉控件之前） */
  headerLeading?: ReactNode
  /** 头部右侧注入位（主栏=分栏/折叠，副栏=关闭面板） */
  headerActions?: ReactNode
}

function WorkbenchAiSidebar({ isActive = true, panel, visible: visibleProp = true, headerLeading, headerActions }: WorkbenchAiSidebarProps): JSX.Element | null {
  const models = useAppStore((s) => s.models)
  const sidebarOpen = useWorkbenchStore((s) => s.sidebarOpen)
  const platformId = panel.platform ?? ''
  const slotId = panel.id
  const draggingNodes = useWorkbenchStore((s) => s.draggingNodes)
  const setDraggingNodes = useWorkbenchStore((s) => s.setDraggingNodes)
  const markdownBlockDrag = useMarkdownBlockDrag()
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const isDirty = useWorkbenchStore((s) => s.isDirty)
  const saveActiveFile = useWorkbenchStore((s) => s.saveActiveFile)
  const visible = visibleProp && sidebarOpen
  // currentModel 由 panel.platform 解析，面板内下拉可就地切换（实例身份=panelId，
  // 平台=可切换的会话槽）。平台配置缺失（用户删掉了该平台）时回落首个可用模型。
  const availableModels = models
  const currentModel = useMemo(() => {
    return (
      availableModels.find((m) => m.id === platformId) ||
      availableModels[0] ||
      models[0]
    )
  }, [availableModels, models, platformId])
  const currentModelId = currentModel?.id ?? ''
  const shouldMountBody = true

  // 上传锁容器为宿主持有的跨 concern 共享原语：attachments 负责获取/释放/代际，
  // 生命周期 hook 经 isUploadBusy 显式读取忙碌态（与单组件时代同一对象的语义一致）。
  const uploadingRef = useRef<WebAiUploadLock | null>(null)
  const isUploadBusy = useCallback(() => Boolean(uploadingRef.current), [])

  // 命令式 store 读取保持原 getState() 时序语义，经显式 getter 传给 attachments。
  const getWorkspacePath = useCallback(() => useWorkbenchStore.getState().workspacePath, [])
  const getDraggingNodes = useCallback(() => useWorkbenchStore.getState().draggingNodes, [])
  const fileOps = useMemo<WebAiAttachmentFileOps>(() => ({
    resolveFileUrl: (imageUrl) => window.api.workbench.resolveFileUrl(imageUrl),
    createTempUploadFile: (params) => window.api.createTempUploadFile(params),
    cleanupUploadTemp: (filePath) => window.api.cleanupUploadTemp(filePath)
  }), [])

  // toast 显示态由宿主持有：上传/注入/拖拽各 concern 共用同一条浮动提示。
  const [toast, setToast] = useState<WebAiToastState | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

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

  const hideToast = useCallback(() => {
    setToast(null)
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
  }, [])

  const {
    mountedSidebarModels,
    sidebarRefs,
    registeredWcIdsRef,
    currentModelIdRef,
    conversationPlatformRef,
    getCardRefCallback,
    ensureSidebarLive,
    beginSidebarActivity,
    endSidebarActivity,
    restorePreservedState
  } = useWebAiLifecycle({
    slotId,
    isActive,
    visible,
    currentModel,
    availableModels,
    isUploadBusy
  })

  const {
    isUploading,
    isExternalFileDragging,
    setIsExternalFileDragging,
    handleDrop,
    stopWaitingForUpload
  } = useWebAiAttachments({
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
  })

  const insertReplyIntoActiveMarkdown = useWorkbenchStore((s) => s.insertReplyIntoActiveMarkdown)
  const saveReplyAsNewMarkdown = useWorkbenchStore((s) => s.saveReplyAsNewMarkdown)
  const saveGeminiCanvasAsNewMarkdown = useWorkbenchStore((s) => s.saveGeminiCanvasAsNewMarkdown)
  const pendingConversationOpen = useWorkbenchStore((s) => s.pendingConversationOpen)
  const consumeConversationOpen = useWorkbenchStore((s) => s.consumeConversationOpen)

  useWorkbenchReplyBridge({
    mountedSidebarModels,
    sidebarRefs,
    insertReplyIntoActiveMarkdown,
    saveReplyAsNewMarkdown,
    saveGeminiCanvasAsNewMarkdown
  })

  // 待定位的会话；卡片可能尚未挂载/仍在加载，交给下方轮询落实导航。
  const [conversationTarget, setConversationTarget] = useState<{
    platformId: string
    url: string
  } | null>(null)

  // governor 热区标记（dev-plan 上传热区豁免）：上传/会话导航期间脚本正在驱动页面，
  // 此刻被 governor 裁决休眠会截断交互；状态结束或实例销毁即摘除。
  useEffect(() => {
    if (!isUploading && !conversationTarget) return
    markKbPanelHot(panel.id)
    return () => unmarkKbPanelHot(panel.id)
  }, [isUploading, conversationTarget, panel.id])

  // webview dom-ready 后的 wcId 注册与 preserved state 恢复（原渲染区内联语义）：
  // wcId 换届先注销旧值，恢复走生命周期的 preserved url/draft 回放。
  const handleWebviewReady = useCallback(
    (modelId: string, wcId: number): void => {
      const oldWcId = registeredWcIdsRef.current.get(modelId)
      if (oldWcId && oldWcId !== wcId) unregisterSidebarWcId(oldWcId)
      registeredWcIdsRef.current.set(modelId, wcId)
      registerSidebarWcId(wcId, slotId)
      void restorePreservedState(modelId)
    },
    [registeredWcIdsRef, restorePreservedState, slotId]
  )

  const handlePlatformChange = useCallback(
    (nextModelId: string): void => {
      useWorkbenchStore.getState().setPanelPlatform(panel.id, nextModelId)
    },
    [panel.id]
  )

  // 笔记属性里的来源会话：切到对应平台并直接加载该会话地址
  useEffect(() => {
    if (!pendingConversationOpen) return
    const { platformId, url, token, target } = pendingConversationOpen
    if (target !== slotId) return
    // 平台失配（用户在路由落地与消费之间的窗口期手动切了平台）：
    // 先把面板就地切回目标平台再加载会话——多平台分槽保活下原平台卡仍在，静默丢弃不可接受
    if (platformId !== panel.platform) {
      useWorkbenchStore.getState().setPanelPlatform(panel.id, platformId)
    }
    consumeConversationOpen(token)
    setConversationTarget({ platformId, url })
  }, [pendingConversationOpen, consumeConversationOpen, slotId, panel.id, panel.platform])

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
  }, [conversationTarget, ensureSidebarLive, beginSidebarActivity, endSidebarActivity, conversationPlatformRef])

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
      const customEvent = e as CustomEvent<{ prompt: string; target?: string }>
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

  // 覆盖层激活：文件拖拽（工作区文件树/系统文件）或 markdown 块拖拽。
  const isDraggingActive =
    Boolean(draggingNodes && draggingNodes.length > 0) ||
    isExternalFileDragging ||
    Boolean(markdownBlockDrag)

  if (!shouldMountBody) return null

  return (
    <WebAiPanelContent
      panel={panel}
      visible={visible}
      headerLeading={headerLeading}
      headerActions={headerActions}
      mountedSidebarModels={mountedSidebarModels}
      availableModels={availableModels}
      currentModelId={currentModelId}
      getCardRefCallback={getCardRefCallback}
      onWebviewReady={handleWebviewReady}
      onPlatformChange={handlePlatformChange}
      toast={toast}
      isUploading={isUploading}
      onStopWaitingForUpload={stopWaitingForUpload}
      isDraggingActive={isDraggingActive}
      draggingNodes={draggingNodes}
      setIsExternalFileDragging={setIsExternalFileDragging}
      handleDrop={handleDrop}
    />
  )

}

export default memo(WorkbenchAiSidebar)
