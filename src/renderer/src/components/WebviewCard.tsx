import { useCallback, useEffect, useRef, useImperativeHandle, forwardRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { noteConversationKey } from '../../../shared/utils/noteIdentity'
import type { CaptureContext } from '../../../shared/types/annotations'
import { registerCaptureContext, unregisterCaptureContext } from '../utils/annotationCaptureContext'
import { defaultSelectors } from '../config/selectors'
import { assistantReplyConfigs } from '../../../shared/config/selectors'
import { generateInsertReplyButtonScript } from '../utils/webviewScripts'
import { useSaveReplyStore } from '../store/saveReplyStore'
import { useAppStore, DEEP_RESEARCH_SUPPORTED_MODEL_IDS, IMAGE_GENERATION_SUPPORTED_MODEL_IDS } from '../store/appStore'
import CustomDropdown, { type DropdownOption } from './CustomDropdown'
import ModelOutputCard from './ModelOutputCard'
import type { FileUploadData } from '../utils/webviewScripts'
import type { ProbeReport, ResearchProbeReport, DomProbeReport, DomProbeOptions } from '../utils/selectorDiagnostics'
import { useWebviewLifecycle } from '../hooks/useWebviewLifecycle'
import { useBrowserUseWebview } from '../hooks/useBrowserUseWebview'
import { useWebviewActions } from '../hooks/useWebviewActions'
import { useSourceAnnotations } from '../hooks/useSourceAnnotations'
import WebviewFindBar from './WebviewFindBar'
import AnnotationCommentCard from './AnnotationCommentCard'
import ExternalAuthOverlay from './ExternalAuthOverlay'
import AgentControlOverlay from './pane-surfaces/web/AgentControlOverlay'
import { clampPopoverPosition } from '../utils/noteInteractions'
import { AppIcon } from './icons/AppIcon'
import agentAvatar from '../assets/logos/agent.png'

interface WebviewCardProps {
  id: string
  name: string
  url: string
  logo: string
  enabled: boolean
  slotIndex: number // 当前卡片所在的位置索引
  compact?: boolean // 紧凑模式：去掉 min-h 限制，适合嵌套在 flex 容器中
  hideHeader?: boolean // 隐藏头部（平台名称、刷新、状态等），适合嵌套在已有控制栏的容器中
  onModelChange?: (modelId: string) => void // 自定义平台切换回调，覆盖默认的 swapModelInSlot
  isolated?: boolean // 隔离模式：不受主界面对话状态（会话锁定、模型阵容锁定）的影响
  headerActions?: React.ReactNode // 自定义头部操作区按钮
  /** 头部最左侧注入区（知识库槽位化 redesign：类型徽章注入位，位于平台切换下拉之前） */
  headerLeading?: React.ReactNode
  /** 知识库槽位紧凑头部（redesign 统一行高）：固定 42px + 贴徽章左距，与导图/浏览器头部行高一致 */
  kbCompactHeader?: boolean
  onNewConversation?: () => void // 自定义「新对话」点击回调（如总结页接 handleResetChat 重开总结 session）；未传则 fallback 到默认 loadURL(newConversationUrl) 行为
  draggableHeader?: boolean // 是否允许头部拖拽窗口
  /** 头部空白区 pointerdown 钩子（自由工作台拖拽排布热区）；按钮等交互元素由拖拽引擎自行排除，与 draggableHeader 的窗口拖拽互不干扰 */
  onHeaderPointerDown?: (event: React.PointerEvent) => void
  /** 头部空白区双击钩子（自由工作台双击最大化） */
  onHeaderDoubleClick?: (event: React.MouseEvent) => void
  /** 辩论模式下的阵营标签（正方/反方），仅 productMode='debate' 时传入 */
  sideLabel?: '正方' | '反方'
  /** 只读历史快照：URL 不匹配/网页打不开时，用本地存的该模型历史回复替代真实页面。reason 表示触发原因。 */
  readonlySnapshot?: { content: string; reason: 'url_mismatch' | 'load_error' | 'no_snapshot' } | null
  /** 历史记录里该模型的原始 URL，用于检测 webview 是否仍停在历史会话页。为空则跳过检测。 */
  expectedUrl?: string
  flat?: boolean // 扁平无边框模式：去除圆角、外边框与阴影，占满整个容器
  onDragStart?: (e: React.PointerEvent<HTMLDivElement>) => void // 开始拖拽窗口的回调
  webviewInstanceId?: string // 同一模型在快捷窗口左右两侧可同时存在
  onWebviewReady?: (webContentsId: number) => void
  /** 选区采集上下文：工作台内传 workbench，其余入口默认 global。 */
  captureContext?: CaptureContext
  /** 外部额外注入的模型选项（如工作台 Agent），仅作 UI 选项展示不污染全局模型阵容 */
  extraModelOptions?: DropdownOption<string>[]
  /** 在 AI 回复操作区注入「存为新文档」按钮（saveOnly 模式），点击弹出工作区选择菜单；工作台侧边栏自带注入逻辑，不要开启 */
  enableSaveToWorkspace?: boolean
  /**
   * 休眠快照外部存储（可选）：提供后休眠 URL/草稿读写该适配器而非内部 ref，
   * 快照随调用方 store 持久化（自由工作台 ai 面板用）；缺省完全走原内部逻辑零回归。
   */
  hibernation?: import('../hooks/useWebviewLifecycle').WebviewHibernationStore
  /** 工作台 Web AI 接入 browser-use（opt-in，缺省不注册且不渲染遮罩） */
  browserUse?: {
    paneId: string
    surface: 'workbench' | 'free'
    visible: boolean
    label: string
    platformId: string
  }
}

export type { FileUploadData }

export interface WebviewCardRef {
  getWebContentsId: () => number | null
  /** 只读暴露内部 webview 元素（Workbench 侧边栏注入按钮 / console-message 监听用） */
  getWebview: () => Electron.WebviewTag | null
  getConversationIdentity: () => Promise<{ url: string; title: string } | null>
  sendMessage: (message: string, twoPhase?: boolean) => Promise<{ success: boolean; error?: string }>
  insertText: (message: string) => Promise<{ success: boolean; error?: string }>
  /** 拖拽注入：在 caret/落点（guest 视口坐标）插入文本，不覆盖既有草稿 */
  insertTextAtPoint: (message: string, point?: { x: number; y: number }) => Promise<{ success: boolean; error?: string }>
  clearInput: () => Promise<{ success: boolean; error?: string }>
  getInputText: () => Promise<{ success: boolean; text?: string; error?: string }>
  uploadFile: (fileData: FileUploadData) => Promise<{ success: boolean; error?: string }>
  enableDeepResearch: () => Promise<{ success: boolean; error?: string }>
  disableDeepResearch: () => Promise<{ success: boolean; error?: string }>
  /** 提取当前 webview 最新回复中的生图（img/canvas/a[href]/blob→data），返回 src 列表与 wcId */
  extractGeneratedImages: () => Promise<{ images: Array<{ src: string; mime?: string }>; wcId: number | null; error?: string }>
  /** 按平台 imageDownload.steps 触发网页内置下载（hover/click），返回 {clicked, wcId}
   *  dryRun=true 时只校验配置并返回 wcId，不执行点击（用于主进程建 ctx 必须先于点击的时序） */
  clickDownloadButtons: (dryRun?: boolean) => Promise<{ clicked: number; wcId: number | null; error?: string }>
  getLatestResponse: (options?: { interactive?: boolean }) => Promise<string>
  reload: () => void
  resetToInitial: () => Promise<{ success: boolean; error?: string }>
  getCurrentUrl: () => string
  loadURL: (url: string) => void
  /** 休眠 webview：保存输入草稿与当前 URL，导航到 about:blank 以释放页面层 V8 堆/DOM（决策 D1：真卸载） */
  suspend: () => Promise<{ success: boolean; savedUrl?: string; savedDraft?: string; error?: string }>
  /** 唤醒 webview：重新加载保存的 URL 并恢复输入草稿 */
  resume: () => Promise<{ success: boolean; error?: string }>
  /** 查询是否处于休眠状态 */
  isHibernated: () => boolean
  /** 查询页面是否已完成加载并注入就绪 */
  isReady: () => boolean
  /** dev-only：对当前页面跑 messageContainer 探针，返回每候选命中报告 */
  probeMessageContainer: () => Promise<ProbeReport>
  /** dev-only：对当前页面跑 researchMode 探针，返回每步命中报告（只读） */
  probeResearchMode: () => Promise<ResearchProbeReport>
  /** dev-only：进入检拾模式，鼠标点选平台页元素后返回其 DOM 结构（祖先链 + 子树） */
  probeDomStructure: (mode: 'pick', opts?: DomProbeOptions) => Promise<DomProbeReport>
  /** dev-only：探测「回复插入」按钮注入点命中情况 */
  probeActionBar: () => Promise<import('../utils/selectorDiagnostics').ActionBarProbeReport>
}

const WebviewCard = forwardRef<WebviewCardRef, WebviewCardProps>(
  (
    {
      id,
      name,
      url,
      logo,
      enabled,
      slotIndex,
      compact,
      hideHeader,
      onModelChange,
      isolated,
      headerActions,
      headerLeading,
      kbCompactHeader,
      onNewConversation,
      draggableHeader,
      flat,
      onDragStart,
      readonlySnapshot,
      expectedUrl,
      sideLabel,
      webviewInstanceId,
      onWebviewReady,
      hibernation,
      browserUse,
      captureContext = 'global',
      extraModelOptions,
      enableSaveToWorkspace,
      onHeaderPointerDown,
      onHeaderDoubleClick
    },
    ref
  ) => {
    const webviewRef = useRef<Electron.WebviewTag>(null)

    const models = useAppStore((state) => state.models)
    const swapModelInSlot = useAppStore((state) => state.swapModelInSlot)
    const productMode = useAppStore((state) => state.productMode)
    const setTaskAssignmentSlot = useAppStore((state) => state.setTaskAssignmentSlot)
    const isNewSession = useAppStore((state) => state.isNewSession)
    const textInserted = useAppStore((state) => state.textInserted)
    const activeModels = useAppStore((state) => state.activeModels)

    // 判断会话是否在进行中：如果不是新会话，或者输入框已经有内容（准备发送），则锁定当前阵容；处于隔离模式（如总结页）则不锁定
    const isSessionActive = !isolated && (!isNewSession || textInserted)
    // 如果当前处于活动会话，且当前模型在活动阵容中，则当前窗口被锁死；处于隔离模式则不锁死
    const isLockedModel = !isolated && isSessionActive && activeModels.some((m) => m.id === id)

    const selectors = defaultSelectors.models[id]

    const onWebviewReadyRef = useRef(onWebviewReady)
    onWebviewReadyRef.current = onWebviewReady
    const reportBrowserUseReadyRef = useRef<(wcId: number) => void>(() => undefined)
    const handleWebviewReadyForLifecycle = useCallback((wcId: number): void => {
      reportBrowserUseReadyRef.current(wcId)
      onWebviewReadyRef.current?.(wcId)
    }, [])

    const {
      isLoading,
      isReady,
      loadError,
      urlMismatch,
      canGoBack,
      canGoForward,
      elapsedSeconds,
      isHibernated,
      hasShownContent,
      methods,
      handleRefresh,
      handleRetry,
      handleCancelLoad,
      handleGoBack,
      handleGoForward,
      startNewConversation
    } = useWebviewLifecycle({
      webviewRef,
      id,
      name,
      url,
      enabled,
      selectors,
      expectedUrl,
      onWebviewReady: handleWebviewReadyForLifecycle,
      hibernation
    })

    const getBrowserUseUrl = useCallback((): string => {
      try {
        const current = webviewRef.current?.getURL() || ''
        if (current && current !== 'about:blank') return current
      } catch {
        // webview 未附着时回退初始 URL
      }
      return url
    }, [url])

    const {
      reportWebviewReady: reportBrowserUseReady,
      overlayActive: browserUseOverlayActive,
      overlayCursor: browserUseOverlayCursor,
      handleOverlayRelease: handleBrowserUseOverlayRelease
    } = useBrowserUseWebview({
      enabled: Boolean(browserUse) && enabled,
      paneId: browserUse?.paneId ?? '',
      webviewRef,
      visible: browserUse?.visible ?? false,
      isHibernated,
      unregisterWhenHibernated: true,
      kind: 'ai',
      surface: browserUse?.surface ?? 'free',
      label: browserUse?.label ?? name,
      platformId: browserUse?.platformId ?? id,
      getUrl: getBrowserUseUrl
    })
    reportBrowserUseReadyRef.current = reportBrowserUseReady

    const { actions, sendStatus: _sendStatus } = useWebviewActions({
      webviewRef,
      id,
      name,
      selectors,
      isReady,
      isLoading,
      isHibernated
    })

    // 原文标注：只认默认工作区的 sources/，不读写当前仓库
    const [sourceKey, setSourceKey] = useState<string | null>(null)
    useEffect(() => {
      if (!enabled) return
      const webview = webviewRef.current
      if (!webview) return
      let alive = true
      const sync = (): void => {
        if (!alive) return
        try {
          const currentUrl = webview.getURL()
          if (!currentUrl.startsWith('https://')) {
            setSourceKey(null)
            return
          }
          setSourceKey(noteConversationKey(currentUrl, webview.getTitle()))
        } catch {
          setSourceKey(null)
        }
      }
      sync()
      webview.addEventListener('dom-ready', sync)
      webview.addEventListener('did-navigate', sync)
      webview.addEventListener('did-navigate-in-page', sync)
      webview.addEventListener('page-title-updated', sync)
      return () => {
        alive = false
        webview.removeEventListener('dom-ready', sync)
        webview.removeEventListener('did-navigate', sync)
        webview.removeEventListener('did-navigate-in-page', sync)
        webview.removeEventListener('page-title-updated', sync)
      }
    }, [enabled, url])
    const sourceAnnotations = useSourceAnnotations(webviewRef, enabled, sourceKey)
    const [hitComment, setHitComment] = useState('')
    const [hitSaving, setHitSaving] = useState(false)
    const [hitError, setHitError] = useState<string | null>(null)

    useEffect(() => {
      setHitComment(sourceAnnotations.hit?.comment ?? '')
      setHitError(null)
    }, [sourceAnnotations.hit?.id, sourceAnnotations.hit?.comment])

    const saveHitComment = async (): Promise<void> => {
      const hit = sourceAnnotations.hit
      if (!hit || !sourceKey || hitSaving) return
      const annotation = sourceAnnotations.annotations.find(item => item.id === hit.id)
      if (!annotation) {
        setHitError('找不到这条原文标注')
        return
      }
      const webview = webviewRef.current
      const source = annotation.source ?? {
        key: sourceKey,
        url: webview?.getURL() ?? '',
        platform: name,
        title: webview?.getTitle() ?? name
      }
      setHitSaving(true)
      setHitError(null)
      try {
        const result = await window.api.annotations.upsertSource(sourceKey, source, {
          ...annotation,
          comment: hitComment.trim(),
          updatedAt: Date.now()
        })
        if (!result.success) {
          setHitError(result.error || '原文标注保存失败')
          return
        }
        sourceAnnotations.updateHitComment(hit.id, hitComment.trim())
        sourceAnnotations.closeHit()
      } finally {
        setHitSaving(false)
      }
    }

    // 声明本 Webview 的采集上下文，主进程只负责读选区，落点由承载入口决定。
    useEffect(() => {
      const webview = webviewRef.current
      if (!webview) return
      let id: number | null = null
      const register = (): void => {
        try {
          id = webview.getWebContentsId()
          registerCaptureContext(id, captureContext)
        } catch {
          id = null
        }
      }
      register()
      webview.addEventListener('dom-ready', register)
      return () => {
        webview.removeEventListener('dom-ready', register)
        if (id !== null) unregisterCaptureContext(id)
      }
    }, [captureContext])

    // 「存为新文档」按钮注入：AI 回复操作区追加保存按钮，点击经 console-message
    // 回传回复 Markdown 与点击坐标，交给全局工作区选择菜单（SaveReplyToWorkspaceMenu）。
    // 仅注入保存按钮（saveOnly）：主窗口/总结页没有活动文档，不支持「插入到当前文档」。
    useEffect(() => {
      if (!enabled || !enableSaveToWorkspace) return
      const webview = webviewRef.current
      if (!webview) return
      const SAVE_PREFIX = '__MC_SAVE_NEW__'
      const inject = (): void => {
        try {
          const modelSel = defaultSelectors.models[id]
          void webview.executeJavaScript(
            generateInsertReplyButtonScript(
              id,
              assistantReplyConfigs[id] || {},
              modelSel || ({ messageContainer: [] } as never),
              { saveOnly: true }
            )
          ).catch(() => undefined)
        } catch { /* webview 可能已导航 */ }
      }
      const onConsole = (event: Electron.ConsoleMessageEvent): void => {
        const msg = event.message || ''
        if (!msg.startsWith(SAVE_PREFIX)) return
        try {
          const payload = JSON.parse(msg.slice(SAVE_PREFIX.length)) as {
            platformId: string
            replyMd: string
            conversationUrl: string
            title: string
            x?: number
            y?: number
          }
          if (!payload.replyMd) return
          // guest 视口坐标换算为宿主窗口坐标（本应用 webview 不做缩放，无需 zoom 换算）
          const rect = webview.getBoundingClientRect()
          // 键盘触发（Enter/空格）时 MouseEvent 坐标是 (0,0)，视为无坐标走居中兜底
          const hasCoords =
            typeof payload.x === 'number' && typeof payload.y === 'number' &&
            (payload.x > 0 || payload.y > 0)
          useSaveReplyStore.getState().openSaveMenu({
            platformId: payload.platformId || id,
            replyMd: payload.replyMd,
            conversationUrl: payload.conversationUrl || '',
            title: payload.title || '',
            x: hasCoords ? rect.left + payload.x! : null,
            y: hasCoords ? rect.top + payload.y! : null
          })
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
        // guest 侧拆除：注入脚本只有幂等注入没有自卸能力，prop 关闭/卸载时
        // 需要主动清掉已附着的按钮、observer 与 bound 标记，否则旧按钮会一直留在页面上
        try {
          void webview.executeJavaScript(`
            (function() {
              try { var o = window.__mcInsertBtnObserver; if (o && o.disconnect) o.disconnect(); } catch (e) {}
              try { delete window.__mcInsertBtnObserver; } catch (e) {}
              try { if (document.documentElement) delete document.documentElement.__mcInsertBtnBoundV3; } catch (e) {}
              try { document.querySelectorAll('.mc-workbench-btn').forEach(function(n) { n.remove(); }); } catch (e) {}
              try { document.querySelectorAll('.mc-action-bar').forEach(function(n) { n.remove(); }); } catch (e) {}
            })();
          `).catch(() => undefined)
        } catch { /* webview 可能已销毁 */ }
      }
    }, [enabled, enableSaveToWorkspace, id])

    useImperativeHandle(
      ref,
      () => ({
        ...actions,
        ...methods,
        isReady: () => isReady
      }),
      [actions, methods, isReady]
    )

    // 任务分配模式或隔离模式支持选择所有可见 AI，因此可选列表为可见模型；多 AI 模式下排除自身
    const visibleModels = models.filter((m) => !m.hidden)
    const dropdownModels = visibleModels.length > 0 ? visibleModels : models
    const availableModels =
      productMode === 'task_assignment' || isolated || !!onModelChange
        ? dropdownModels
        : dropdownModels.filter((m) => m.id !== id)

    const baseModelOptions: DropdownOption<string>[] = availableModels.map((m) => ({
      value: m.id,
      label: m.name,
      logo: m.logo
    }))
    const modelOptions: DropdownOption<string>[] = extraModelOptions
      ? [...extraModelOptions, ...baseModelOptions]
      : baseModelOptions

    const handleNewConversation = (): void => {
      startNewConversation()
      // 只有在非活动状态下才允许其重置全局会话标志，防止破坏其他窗口的锁
      if (!useAppStore.getState().activeModels.length) {
        useAppStore.getState().setNewSession(true)
      }
    }

    if (!enabled) {
      return (
        <div
          className={`flex flex-col h-full opacity-50 overflow-hidden ${flat ? 'bg-white dark:bg-neutral-900' : 'rounded-2xl glass-panel shadow-md ring-1 ring-black/5 dark:ring-white/10'} ${compact ? '' : 'min-h-[480px]'}`}
        >
          <div
            className={`p-4 border-b ${flat ? 'border-gray-200/60 bg-white dark:border-white/10 dark:bg-neutral-900' : 'border-white/40 dark:border-white/10'} flex justify-between items-center`}
          >
            <div className="flex items-center gap-3 opacity-50">
              <img alt={`${name} logo`} className="w-6 h-6" src={logo} />
              <h2 className="font-semibold text-text-secondary">{name}</h2>
            </div>
          </div>
          <div className="flex-1 p-4 flex items-center justify-center text-gray-600 dark:text-gray-300 min-h-0">
            此模型已禁用
          </div>
        </div>
      )
    }

    return (
      <div
        className={`flex flex-col h-full overflow-hidden ${flat ? 'bg-white dark:bg-neutral-900' : 'rounded-2xl glass-panel shadow-md ring-1 ring-black/5 dark:ring-white/10'} ${compact ? '' : 'min-h-[480px]'}`}
      >
        {!hideHeader && (
          <div
            {...(onHeaderPointerDown ? { 'data-pane-menu': true } : {})}
            className={`${kbCompactHeader ? 'h-[42px] pl-1.5 pr-1.5 py-0' : 'p-3'} border-b ${flat ? 'border-gray-200/60 bg-white dark:border-white/10 dark:bg-neutral-900' : 'border-white/40 p-4 dark:border-white/10'} flex justify-between items-center gap-1.5 ${draggableHeader ? 'drag-region select-none' : ''} ${
              onHeaderPointerDown ? 'cursor-grab active:cursor-grabbing select-none' : ''
            }`}
            onPointerDown={
              draggableHeader || onHeaderPointerDown
                ? (e): void => {
                    onHeaderPointerDown?.(e)
                    if (!draggableHeader) return
                    const target = e.target as HTMLElement
                    if (
                      target.closest('button') ||
                      target.closest('.no-drag') ||
                      target.closest('input') ||
                      target.closest('select')
                    )
                      return
                    if (target.closest('.drag-region') || target === e.currentTarget) {
                      e.currentTarget.setPointerCapture(e.pointerId)
                      window.api.windowDragStart()
                      if (onDragStart) {
                        onDragStart(e)
                      }
                    }
                  }
                : undefined
            }
            onDoubleClick={
              onHeaderDoubleClick
                ? (e): void => {
                    const target = e.target as HTMLElement
                    if (target.closest('button, input, select, a, [data-no-pane-drag]')) return
                    onHeaderDoubleClick(e)
                  }
                : undefined
            }
          >
            {headerLeading}
            <div
              // flex-1 撑满后的空白区属于头部拖拽热区；交互已由 button/input/select 精确排除，
              // 再套 no-drag 会把整条中段变成拖拽死区。
              className="flex-1 min-w-0"
              title={isSessionActive ? '当前对话进行中，需开启新对话才可更换模型' : ''}
            >
              <CustomDropdown
                value={id}
                disabled={isSessionActive}
                onChange={(modelId): void => {
                  if (onModelChange) {
                    onModelChange(modelId)
                  } else if (productMode === 'task_assignment') {
                    setTaskAssignmentSlot(slotIndex, modelId)
                  } else {
                    swapModelInSlot(slotIndex, modelId)
                  }
                }}
                placeholder={name}
                className="relative"
                dropdownWidth="w-48"
                buttonClassName={`flex items-center justify-between gap-2 rounded-lg px-2 py-1 ${kbCompactHeader ? '' : '-ml-2'} transition-colors ${isSessionActive ? 'opacity-50 cursor-not-allowed' : 'hover:bg-gray-100 dark:hover:bg-white/[0.08]'}`}
                renderButton={(): JSX.Element => (
                  <div className="flex items-center gap-2">
                    <img alt={`${name} logo`} className="w-6 h-6" src={logo} />
                    <h2 className="font-semibold text-text-primary">{name}</h2>
                    {sideLabel && (
                      <span
                        className={`text-xs font-bold px-1.5 py-0.5 rounded-md ${
                          sideLabel === '正方'
                            ? 'bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                            : 'bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300'
                        }`}
                      >
                        {sideLabel}
                      </span>
                    )}
                  </div>
                )}
                renderOption={(option, _isSelected, onSelect): JSX.Element => {
                  const model = models.find((m) => m.id === option.value)
                  const hasDeepResearch = model && DEEP_RESEARCH_SUPPORTED_MODEL_IDS.has(model.id)
                  const hasImageGen = model && IMAGE_GENERATION_SUPPORTED_MODEL_IDS.has(model.id)
                  const isLocalAgent = option.value === 'local-agent'
                  return (
                    <button
                      type="button"
                      onClick={onSelect}
                      className="w-full flex items-center justify-between gap-3 px-3 py-2 hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors text-left"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {option.logo ? (
                          <img
                            alt={model?.name || option.label}
                            className="w-5 h-5 shrink-0"
                            src={model?.logo || option.logo}
                          />
                        ) : isLocalAgent ? (
                          <img src={agentAvatar} alt="Agent" className="w-5 h-5 shrink-0" />
                        ) : null}
                        <span className="text-text-primary text-sm truncate">{option.label}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {hasDeepResearch && (
                          <AppIcon name="biotech" size={16} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors" title="深度研究" />
                        )}
                        {hasImageGen && (
                          <AppIcon name="image" size={16} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors" title="AI 生图" />
                        )}
                      </div>
                    </button>
                  )
                }}
                options={modelOptions}
              />
            </div>

            <div className={`flex items-center gap-1.5 group ${draggableHeader ? 'no-drag' : ''}`}>
              <button
                type="button"
                onClick={handleGoBack}
                disabled={!canGoBack}
                className={`w-7 h-7 rounded-md flex items-center justify-center transition-all opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto ${canGoBack ? 'text-gray-400 hover:text-gray-700 hover:bg-black/[0.06] dark:hover:text-gray-100 dark:hover:bg-white/[0.08]' : 'text-gray-300 dark:text-gray-600'}`}
                title="后退"
              >
                <AppIcon name="arrow_back" size={18} />
              </button>
              <button
                type="button"
                onClick={handleGoForward}
                disabled={!canGoForward}
                className={`w-7 h-7 rounded-md flex items-center justify-center transition-all opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto ${canGoForward ? 'text-gray-400 hover:text-gray-700 hover:bg-black/[0.06] dark:hover:text-gray-100 dark:hover:bg-white/[0.08]' : 'text-gray-300 dark:text-gray-600'}`}
                title="前进"
              >
                <AppIcon name="arrow_forward" size={18} />
              </button>
              <button
                type="button"
                onClick={handleRefresh}
                className="w-7 h-7 rounded-md flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-black/[0.06] dark:hover:text-gray-100 dark:hover:bg-white/[0.08] transition-colors"
                title="刷新当前窗口"
              >
                <AppIcon name="refresh" size={18} />
              </button>
              {selectors?.newConversationUrl &&
                (productMode === 'task_assignment' || onNewConversation) && (
                  <button
                    type="button"
                    onClick={onNewConversation ?? handleNewConversation}
                    disabled={isLockedModel}
                    className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors ${isLockedModel ? 'text-gray-300 dark:text-gray-600 cursor-not-allowed' : 'text-gray-400 hover:text-gray-700 hover:bg-black/[0.06] dark:hover:text-gray-100 dark:hover:bg-white/[0.08]'}`}
                    title={
                      isLockedModel
                        ? '当前模型参与了全局会话，请使用底部的全局新对话按钮'
                        : '新对话'
                    }
                  >
                    <AppIcon name="new_session" size={18} />
                  </button>
                )}
              {headerActions}
            </div>
          </div>
        )}

        <div className="flex-1 relative min-h-0">
          <WebviewFindBar
            webviewRef={webviewRef}
            disabled={!isReady || isHibernated || Boolean((loadError || urlMismatch) && readonlySnapshot)}
          />
          {isLoading && !loadError && (
            hasShownContent ? (
              // 已有内容后的加载反馈降级为不拦截点击的悬浮指示：
              // 导航期间旧内容保持可见可交互（浏览器语义），不再全屏遮挡。
              <div className="absolute top-2 left-1/2 -translate-x-1/2 z-10 pointer-events-none flex items-center gap-2 px-2.5 py-1 rounded-full bg-white/90 border border-gray-200 dark:border-white/10 dark:bg-neutral-800/90 shadow-sm">
                <div className="w-3.5 h-3.5 border-2 border-primary border-t-transparent rounded-full animate-spin"></div>
                {elapsedSeconds >= 10 && (
                  <span className="text-xs text-text-secondary">{elapsedSeconds}s</span>
                )}
              </div>
            ) : (
            <div className="absolute inset-0 flex items-center justify-center bg-app/50 z-10">
              <div className="flex flex-col items-center gap-3 p-4">
                <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin"></div>
                <span className="text-sm text-text-secondary">
                  {elapsedSeconds >= 15
                    ? '页面加载较慢，请耐心等待...'
                    : `已等待 ${elapsedSeconds}s...`}
                </span>
                {elapsedSeconds >= 25 && (
                  <button
                    type="button"
                    onClick={handleCancelLoad}
                    className="px-4 py-1.5 bg-gray-100 text-text-secondary rounded-lg hover:bg-gray-200 dark:bg-white/10 dark:hover:bg-white/15 transition-colors text-sm"
                  >
                    取消
                  </button>
                )}
              </div>
            </div>
            )
          )}

          {(urlMismatch || loadError) && readonlySnapshot && (
            <div className="absolute inset-0 z-20 bg-app flex flex-col">
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 border-b border-amber-200 text-amber-800 text-xs dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200">
                <AppIcon name="history" size={16} />
                <span className="font-medium">历史快照模式</span>
                <span className="text-amber-600 dark:text-amber-300/80">
                  {loadError
                    ? '· 页面加载失败'
                    : readonlySnapshot.reason === 'no_snapshot'
                      ? '· URL 与历史不符且无本地快照'
                      : '· URL 与历史记录不符，显示本地历史回复'}
                </span>
              </div>
              {readonlySnapshot.content ? (
                <div className="flex-1 min-h-0 overflow-auto">
                  <ModelOutputCard
                    id={id}
                    name={name}
                    logo={logo}
                    content={readonlySnapshot.content}
                    selected={true}
                    onToggle={(): void => {}}
                  />
                </div>
              ) : (
                <div className="flex-1 flex items-center justify-center text-text-secondary text-sm">
                  未保存该模型的本地回复，请重新加载原始网页
                </div>
              )}
              {loadError && (
                <div className="flex justify-center py-2 border-t border-gray-100 dark:border-white/10">
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="px-4 py-1.5 bg-primary-fill text-white rounded-lg hover:opacity-90 transition-opacity text-sm"
                  >
                    重试加载
                  </button>
                </div>
              )}
            </div>
          )}

          {loadError && !readonlySnapshot && (
            <div className="absolute inset-0 flex items-center justify-center bg-app/80 z-10">
              <div className="flex flex-col items-center gap-3 p-6 max-w-sm bg-white dark:bg-neutral-800 rounded-2xl border border-transparent dark:border-white/10 shadow-soft">
                <AppIcon name={loadError.icon} className="text-red-500" size={48} />
                <p className="text-sm text-text-primary text-center font-medium">
                  {loadError.title}
                </p>
                <p className="text-xs text-text-secondary text-center font-mono">
                  {loadError.subtitle}
                </p>
                <button
                  type="button"
                  onClick={handleRetry}
                  className="mt-1 px-4 py-2 bg-primary-fill text-white rounded-lg hover:opacity-90 transition-opacity text-sm"
                >
                  重试
                </button>
              </div>
            </div>
          )}

          {/* 休眠覆盖层（片段 A，决策 D1）：真卸载页面层后展示，点击唤醒重新 loadURL + 恢复草稿。 */}
          {isHibernated && !readonlySnapshot && (
            <div className="absolute inset-0 flex items-center justify-center bg-app/90 z-20 backdrop-blur-sm">
              <div className="flex flex-col items-center gap-3 p-6 max-w-xs">
                <AppIcon name="bedtime" size={36} className="text-text-secondary" />
                <p className="text-sm text-text-primary font-medium text-center">
                  已休眠以节省内存
                </p>
                <p className="text-xs text-text-secondary text-center">点击唤醒以继续使用</p>
                <button
                  type="button"
                  onClick={(): void => {
                    // 手动唤醒即扩容一枚活跃 webview：resume 后补一轮容量裁决，
                    // 与 MainPage/QuickPage 的唤醒后 enforce 姿势对齐——
                    // 覆盖层按钮此前是绕过配额治理的旁路，连续手动唤醒可突破硬上限。
                    // enforceCapacity 内部含活动任务护栏，采集/发送期间自动跳过。
                    void methods.resume().finally(() => {
                      void useAppStore.getState().enforceWebviewCapacity()
                    })
                  }}
                  className="mt-2 px-4 py-2 bg-primary-fill text-white rounded-lg hover:opacity-90 transition-opacity text-sm"
                >
                  立即唤醒
                </button>
              </div>
            </div>
          )}

          <webview
            ref={webviewRef}
            id={webviewInstanceId ?? `webview-${id}`}
            src="about:blank"
            partition="persist:shared"
            className={`w-full h-full ${((loadError || urlMismatch) && readonlySnapshot) || isHibernated ? 'invisible pointer-events-none' : ''}`}
            // React 18 会丢弃自定义元素上的布尔属性 allowpopups={true}，必须传字符串确保挂出真实 DOM 属性，
            // 否则跨域 iframe（如 Gemini 账号菜单 ogs.google.com）内的 target="_blank" 无法触发 setWindowOpenHandler。
            allowpopups={'true' as unknown as boolean}
            tabIndex={-1}
          />
          <ExternalAuthOverlay webviewRef={webviewRef} />
          {browserUse && (
            <AgentControlOverlay
              active={browserUseOverlayActive}
              cursor={browserUseOverlayCursor}
              onRelease={handleBrowserUseOverlayRelease}
            />
          )}

          {/* 原文高亮点击后的评论卡片：评论只在渲染层读取，不进入第三方页面上下文。
              用 body 级 fixed 浮层，避免被 WebviewCard 的 overflow-hidden 裁切。 */}
          {sourceAnnotations.hit &&
            createPortal(
              <AnnotationCommentCard
                className="fixed z-[60]"
                style={clampPopoverPosition(
                  sourceAnnotations.hit.x - 20,
                  sourceAnnotations.hit.y - 20,
                  { width: window.innerWidth, height: window.innerHeight }
                )}
                clampBounds="viewport"
                title="修改评论"
                quote={sourceAnnotations.hit.quote}
                value={hitComment}
                onChange={setHitComment}
                onCancel={sourceAnnotations.closeHit}
                onSave={() => void saveHitComment()}
                saveLabel="保存标注"
                busy={hitSaving}
                error={hitError}
                footerStart={
                  <button
                    type="button"
                    onClick={async () => {
                      const hit = sourceAnnotations.hit
                      if (!hit || !sourceKey) return
                      if (!window.confirm('删除后所有工作区的原文高亮都会消失，确定删除？')) return
                      const result = await window.api.annotations.deleteSource(sourceKey, hit.id)
                      if (result.success) {
                        sourceAnnotations.closeHit()
                        sourceAnnotations.refresh()
                      }
                    }}
                    className="text-caption text-rose-500 hover:underline"
                  >
                    删除标注
                  </button>
                }
              />,
              document.body
            )}
          {sourceAnnotations.error && (
            <div className="absolute bottom-3 left-3 z-30 rounded-lg bg-rose-500/90 px-3 py-1.5 text-caption text-white shadow-lg">
              {sourceAnnotations.error}
            </div>
          )}
        </div>
      </div>
    )
  }
)

WebviewCard.displayName = 'WebviewCard'

export default WebviewCard
