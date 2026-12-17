import { useState, useEffect, lazy, Suspense } from 'react'
import Layout from './components/Layout'
import MainPage from './pages/MainPage'
import SummaryPage from './pages/SummaryPage'
import SettingsPage from './pages/SettingsPage'
import QuickPage from './pages/QuickPage'
import ToolbarPage from './pages/ToolbarPage'
import HistoryDrawer from './components/HistoryDrawer'
import NoteCaptureModal from './components/NoteCaptureModal'
import SaveReplyToWorkspaceMenu from './components/SaveReplyToWorkspaceMenu'
import WorkbenchPage from './pages/WorkbenchPage'
import FreeWorkbenchPage from './pages/FreeWorkbenchPage'
import { initializeStore, useAppStore, SummaryHistoryItem } from './store/appStore'
import { flushAllWorkbenchPaneBuffers, useWorkbenchStore } from './store/workbenchStore'
import { getAgentSessionStore } from './store/agentSessionStore'
import { useFreeWorkbenchStore } from './store/freeWorkbenchStore'
import { initWebviewResourceGovernor } from './services/webviewResourceGovernor'
import { openExternalLinkInApp } from './utils/externalLinkRouting'
import { openUrlInAppBrowser } from './utils/browserOpenRouting'
import type { HistoryItem } from './store/appStore'
import type { AppQuitProblem } from '../../shared/types/update'

/**
 * 把历史会话还原为自由工作台布局（设计文档 1.2）：
 * - free_workbench 历史：按 participants 的 pane 名册重建 ai 面板（同 paneId 复用，续写键不断）；
 * - multi_ai 历史：按 models/slotUrls 还原为并排 ai 面板；
 * - URL 清单经 webviewRefs[paneId] 异步加载（等待卡片注册），还原后锚定 freeSessionId 供 Auto-Append；
 * - 超配额（>4）按 FREE_MAX_PANES 截断；预休眠快照态的配额治理属于 Phase 4，本阶段先常载。
 */
async function restoreHistoryToFreeWorkbench(item: HistoryItem): Promise<void> {
  const appStore = useAppStore.getState()
  appStore.stopMonitoring()
  appStore.stopFreeMonitoring()

  // free 历史的 pane 名册：取各轮 participants 的首次出现顺序（保持布局稳定），无参与者信息退回 models
  const roster: Array<{ paneId: string; modelId: string }> = []
  const seen = new Set<string>()
  for (const turn of item.turns ?? []) {
    for (const participant of turn.participants ?? []) {
      if (seen.has(participant.paneId)) continue
      seen.add(participant.paneId)
      roster.push({ paneId: participant.paneId, modelId: participant.modelId })
    }
  }

  const fwStore = useFreeWorkbenchStore.getState()
  if (!fwStore.initialized) await fwStore.init()
  const loadList = useFreeWorkbenchStore.getState().restoreLayoutFromHistory({
    modelIds: item.models,
    urlsBySlot: item.slotUrls,
    urlsByKey: item.urls,
    paneRoster: roster.length > 0 ? roster : undefined
  })

  appStore.setProductMode('free_workbench')
  useAppStore.setState({ freeSessionId: item.id, currentConversationId: item.id })

  // Gemini 账号前缀：历史记录里的会话属于「当初对话的那个账号」，还原必须回到原账号——
  // 拼到当前账号只会得到 404（该会话在另一个账号下根本不存在）。因此优先沿用历史 URL
  // 自带的 /u/N/；仅存量旧数据（保存时账号段被归一掉）才回落到当前账号前缀。
  const geminiPrefix = ((): string => {
    const gemini = useAppStore.getState().models.find((m) => m.id === 'gemini')
    try {
      const u = new URL(gemini?.url || 'https://gemini.google.com/app')
      const parts = u.pathname.split('/').filter(Boolean)
      if (parts[0] === 'u' && parts[2] === 'app') return `https://gemini.google.com/u/${parts[1]}/app`
      // 账号索引可能只体现在 ?authuser=N 上（如 …/app?authuser=2）
      const authuser = u.searchParams.get('authuser')
      if (authuser && /^\d+$/.test(authuser)) return `https://gemini.google.com/u/${authuser}/app`
    } catch {
      // URL 解析失败用默认前缀
    }
    return 'https://gemini.google.com/app'
  })()
  const rewriteUrl = (paneId: string, url: string): string => {
    const pane = useFreeWorkbenchStore.getState().panes[paneId]
    if (pane?.type === 'ai' && pane.modelId === 'gemini' && url.includes('gemini.google.com')) {
      try {
        const u = new URL(url)
        const parts = u.pathname.split('/').filter(Boolean)
        // 历史已带账号段：原样还原，不改账号
        if (parts[0] === 'u' && parts[2] === 'app' && parts[3]) return url
        const conversationId =
          parts[0] === 'app' && parts[1] ? parts[1] : parts[0] === 'u' && parts[2] === 'app' && parts[3] ? parts[3] : undefined
        if (conversationId) return `${geminiPrefix}/${conversationId}`
      } catch {
        // 解析失败用原 URL
      }
    }
    return url
  }

  // 面板 ref 注册晚于 React 提交：轮询等待最多 5s，到位即 loadURL；读不进会话的平台保持主页常载
  for (const [paneId, url] of Object.entries(loadList)) {
    void (async () => {
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        if (useAppStore.getState().freeSessionId !== item.id) return
        const ref = useAppStore.getState().webviewRefs.get(paneId)
        if (ref) {
          ref.loadURL(rewriteUrl(paneId, url))
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
    })()
  }
}

// 诊断页仅在 dev 构建 reachable：生产构建里 import.meta.env.DEV=false，
// 下面的动态 import 会被 Rollup 当作死代码剔除，DiagnosticsPage 不会进包。
const DiagnosticsPage = import.meta.env.DEV
  ? lazy(() => import('./pages/DiagnosticsPage'))
  : null

function MainApp(): JSX.Element {
  const { currentPage, setCurrentPage, productMode } = useAppStore()
  const isHistoryOpen = useAppStore((s) => s.isHistoryOpen)
  const setHistoryOpen = useAppStore((s) => s.setHistoryOpen)
  const setPendingHistoryRestore = useAppStore((s) => s.setPendingHistoryRestore)
  const setProductMode = useAppStore((s) => s.setProductMode)
  const [isInitialized, setIsInitialized] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hasWorkbenchOpened, setHasWorkbenchOpened] = useState(false)
  // 记录是否曾经进入过自由工作台，首次进入后保持挂载避免 <webview> 反复重载
  const [hasFreeWorkbenchOpened, setHasFreeWorkbenchOpened] = useState(false)
  // 记录是否曾经打开过 SummaryPage，用于延迟渲染
  const [hasSummaryOpened, setHasSummaryOpened] = useState(false)
  // 设置页首次进入后保活，避免每次从工作台切入都重建整棵设置树。
  const [hasSettingsOpened, setHasSettingsOpened] = useState(false)
  const [initialSummaryItem, setInitialSummaryItem] = useState<SummaryHistoryItem | undefined>(undefined)

  useEffect(() => {
    if (!isInitialized || currentPage !== 'main') return
    if (productMode === 'workbench' && !hasWorkbenchOpened) {
      setHasWorkbenchOpened(true)
    }
  }, [isInitialized, currentPage, productMode, hasWorkbenchOpened])

  useEffect(() => {
    if (!isInitialized || currentPage !== 'main') return
    if (productMode === 'free_workbench' && !hasFreeWorkbenchOpened) {
      setHasFreeWorkbenchOpened(true)
    }
  }, [isInitialized, currentPage, productMode, hasFreeWorkbenchOpened])

  useEffect(() => {
    if (!isInitialized || currentPage !== 'settings' || hasSettingsOpened) return
    setHasSettingsOpened(true)
  }, [isInitialized, currentPage, hasSettingsOpened])

  // 摘录取自其他窗口的「打开」跳转：聚焦主窗口后由这里负责切到工作台并打开目标文档。
  // 事件只发往主窗口，因此仅在主窗口挂载监听（#quick 等窗口不加载工作台状态）。
  useEffect(() => {
    if (window.location.hash === '#quick' || window.location.hash === '#toolbar') return
    return window.api.annotations.onOpenCapturedDocument((ref) => {
      void (async () => {
        useAppStore.getState().setCurrentPage('main')
        useAppStore.getState().setProductMode('workbench')
        const workbench = useWorkbenchStore.getState()
        // 首次进入工作台时初始化尚未完成：await 整个 init 结束再操作，避免恢复流程覆盖本次打开
        await workbench.initWorkbench()
        const normalize = (p?: string | null) =>
          (p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
        if (normalize(ref.workspaceRoot) !== normalize(useWorkbenchStore.getState().workspacePath)) {
          const result = await useWorkbenchStore.getState().setWorkspaceFolder(ref.workspaceRoot)
          if (result !== 'switched') return
        }
        await useWorkbenchStore.getState().openFile(ref.relativePath, { forcePermanent: true })
      })()
    })
  }, [])

  // 应用内浏览器目标名册同步（主窗口专属）：作为 AI 面板外链的路由判据。
  // 自由组合模式下上报可见的 web 面板 id；文档工作台模式恒定上报激活态——
  // 编辑区网页标签落地后，侧边槽位装满时编辑区随时可兜底（名册键名沿用
  // 'workbench:browser-slot' 以免牵动主进程）；其他模式清空让主进程直接走系统浏览器。
  useEffect(() => {
    if (window.location.hash === '#quick' || window.location.hash === '#toolbar') return
    if (!isInitialized) {
      window.api.syncFreeBrowserPanes([])
      return
    }
    const computeActiveBrowserTargets = (): string[] => {
      const { currentPage: page, productMode: mode } = useAppStore.getState()
      if (page !== 'main') return []
      if (mode === 'free_workbench') {
        return Object.entries(useFreeWorkbenchStore.getState().panes)
          .filter(([, pane]) => pane.type === 'web')
          .map(([id]) => id)
      }
      if (mode === 'workbench') {
        return ['workbench:browser-slot']
      }
      return []
    }

    let lastRosterKey: string | null = null
    const sync = (): void => {
      const targets = computeActiveBrowserTargets()
      const rosterKey = [...targets].sort().join(',')
      if (rosterKey === lastRosterKey) return
      lastRosterKey = rosterKey
      window.api.syncFreeBrowserPanes(targets)
    }
    sync()
    const unsubApp = useAppStore.subscribe((state, prev) => {
      if (state.currentPage !== prev.currentPage || state.productMode !== prev.productMode) sync()
    })
    const unsubFree = useFreeWorkbenchStore.subscribe((state, prev) => {
      if (state.panes !== prev.panes) sync()
    })
    return () => {
      unsubApp()
      unsubFree()
      window.api.syncFreeBrowserPanes([])
    }
  }, [isInitialized])

  // AI 面板外链落地（主窗口专属）：按当前产品模式路由到自由工作台浏览器面板
  // 或文档工作台侧边浏览器槽位；若槽位已满/面板已关闭则回退系统浏览器。
  useEffect(() => {
    if (window.location.hash === '#quick' || window.location.hash === '#toolbar') return
    return window.api.onWebviewOpenBrowserPane(({ url }) => {
      if (typeof url !== 'string') return
      openExternalLinkInApp(url)
    })
  }, [])

  // CLI/外部脚本「在应用内浏览器打开网址」（browseruse:open-url 仲裁落地）。
  // 单监听方：quick/toolbar 无主窗口语义不注册；回执必须发出，
  // 主进程把失败如实回报给调用方，启动脚本依赖准确失败信号回退系统浏览器。
  useEffect(() => {
    if (window.location.hash === '#quick' || window.location.hash === '#toolbar') return
    return window.api.onBrowserUseOpenUrl?.(({ requestId, url, forceNewTab }) => {
      const outcome = openUrlInAppBrowser(url, forceNewTab)
      void window.api
        .browserUseOpenUrlResult({
          requestId,
          ...(outcome.ok ? { reused: outcome.reused === true } : { error: outcome.error ?? '打开失败', ...(outcome.code ? { code: outcome.code } : {}) })
        })
        .catch(() => undefined)
    })
  }, [])

  // 监听 location hash 自动进入 quick 页
  useEffect(() => {
    const checkHash = () => {
      if (window.location.hash === '#quick') {
        setCurrentPage('quick')
      }
      if (import.meta.env.DEV && window.location.hash === '#diagnostics') {
        setCurrentPage('diagnostics')
      }
    }
    checkHash()
    window.addEventListener('hashchange', checkHash)
    return () => window.removeEventListener('hashchange', checkHash)
  }, [setCurrentPage])

  // 初始化应用状态
  useEffect(() => {
    const init = async () => {
      try {
        console.log('开始初始化...')
        await initializeStore()
        console.log('初始化完成')
      } catch (err) {
        console.error('Store 初始化失败:', err)
        setError(String(err))
      } finally {
        setIsInitialized(true)
      }
    }
    
    // 延迟执行，确保 DOM 和 API 准备好
    const timer = setTimeout(init, 100)
    
    return () => {
      clearTimeout(timer)
    }
    // 只在挂载时初始化一次；写成 [isInitialized] 会在初始化完成后再次触发整套读取
  }, [])

  // 初始化超时保护：超时后显示错误界面而非用未初始化状态渲染
  useEffect(() => {
    if (isInitialized) return
    const timeout = setTimeout(() => {
      if (!isInitialized) {
        console.warn('初始化超时，显示错误界面')
        setError('初始化超时，请点击重新加载')
      }
    }, 10000) // 放宽到 10 秒，冷启动磁盘 IO 可能较慢
    return () => clearTimeout(timeout)
  }, [isInitialized])

  // 当首次切换到 SummaryPage 时，记录状态
  useEffect(() => {
    if (currentPage === 'summary' && !hasSummaryOpened) {
      setHasSummaryOpened(true)
    }
  }, [currentPage, hasSummaryOpened])

  // 注册诊断窗口透传监听（仅 dev，生产构建不注册无入口的空监听）
  const registerDiagnosticsRelay = useAppStore((s) => s.registerDiagnosticsRelay)
  useEffect(() => {
    if (!import.meta.env.DEV) return
    const off = registerDiagnosticsRelay()
    return off
  }, [registerDiagnosticsRelay])

  // WebviewResourceGovernor（7.x）：统一配额池裁决 + 内存压力/进程崩溃消费 + 退休池清扫。
  // 常驻整个主窗口生命周期，幂等启动。
  useEffect(() => {
    if (window.location.hash === '#quick' || window.location.hash === '#toolbar') return
    initWebviewResourceGovernor()
  }, [])

  // 托盘退出也要经过可视化编辑的未保存确认；窗口关闭本身只隐藏到托盘，不会丢稿。
  useEffect(() => {
    if (
      !window.api.notifyQuitGuardReady ||
      !window.api.onAppQuitRequested ||
      !window.api.respondAppQuit
    ) {
      return
    }
    window.api.notifyQuitGuardReady()
    return window.api.onAppQuitRequested((request) => {
      void (async () => {
        let responded = false
        const respond = (allow: boolean, problem?: AppQuitProblem): void => {
          if (responded) return
          responded = true
          window.api.respondAppQuit(request.requestId, allow, problem)
        }
        const fail = (problem: AppQuitProblem): void => respond(false, problem)

        try {
          const appState = useAppStore.getState()
          if (
            request.reason === 'update' &&
            (appState.monitor.isMonitoring || appState.freeMonitor.isMonitoring)
          ) {
            fail('WORK_ACTIVE')
            return
          }

          // 退出兜底刷盘：监控期间历史写盘有 10s 节流，必须先强制落盘当前轮
          // 并等整条待写队列清空，与工作台缓冲并行进行、在最终回应前收齐。
          const historyFlush = appState
            .flushAllHistoryMonitoring({ requireSaved: request.reason === 'update' })
            .then(() => true, () => false)
          // 自由工作台文件面板缓冲冲刷：与历史队列并行启动。
          const paneBuffersFlush = flushAllWorkbenchPaneBuffers()
          let paneSaved = true
          try {
            paneSaved = await paneBuffersFlush
          } catch {
            paneSaved = request.reason !== 'update'
          }
          if (!paneSaved) {
            fail('SAVE_FAILED')
            return
          }

          const store = useWorkbenchStore.getState()
          store.flushMarkdownSync()
          const { htmlVisualEditing, htmlEditLeaveGuard, flushDocumentAnnotations } = store
          if (htmlVisualEditing && !htmlEditLeaveGuard) {
            fail('SAVE_FAILED')
            return
          }
          if (!(await historyFlush)) {
            fail('SAVE_FAILED')
            return
          }

          const finishWithAnnotations = async (): Promise<void> => {
            let annotationSaved = true
            try {
              annotationSaved = (await flushDocumentAnnotations()).saved
            } catch {
              annotationSaved = false
            }
            if (!annotationSaved) {
              if (request.reason === 'update') fail('SAVE_FAILED')
              else respond(false)
              return
            }
            // docx 编辑会话只注册 leaveGuard（不置 htmlVisualEditing）：
            // 两者任一存在都必须走用户裁决，不能静默写盘或跳过确认。
            if (!htmlVisualEditing && !htmlEditLeaveGuard && useWorkbenchStore.getState().isDirty) {
              try {
                const saved = await useWorkbenchStore.getState().saveActiveFile()
                if (!saved.saved) {
                  if (request.reason === 'update') fail('SAVE_FAILED')
                  else respond(false)
                  return
                }
              } catch {
                if (request.reason === 'update') fail('SAVE_FAILED')
                else respond(false)
                return
              }
            }
            respond(true)
          }

          if (!htmlEditLeaveGuard) {
            await finishWithAnnotations()
            return
          }

          try {
            const decision = await htmlEditLeaveGuard()
            if (decision === 'cancelled') {
              if (request.reason === 'update') fail('SAVE_DECLINED')
              else respond(false)
              return
            }
          } catch {
            fail('SAVE_FAILED')
            return
          }
          await finishWithAnnotations()
        } catch {
          fail('SAVE_FAILED')
        }
      })()
    })
  }, [])

  useEffect(() => {
    if (!window.api.onWindowCloseRequested || !window.api.respondWindowClose) return
    return window.api.onWindowCloseRequested(async () => {
      // 与退出拦截同理：历史写盘节流在关闭瞬间会丢最后几秒内容，先强制刷盘再等队列清空。
      const historyFlush = useAppStore.getState().flushAllHistoryMonitoring()
      const paneBuffersFlush = flushAllWorkbenchPaneBuffers()
      const baseRespond = window.api.respondWindowClose
      const respondWindowClose = (allow: boolean): void => {
        void paneBuffersFlush.then(
          (paneSaved) => baseRespond(allow && paneSaved),
          () => baseRespond(allow)
        )
      }
      const store = useWorkbenchStore.getState()
      store.flushMarkdownSync()
      const annotationFlush = await store.flushDocumentAnnotations()
      await historyFlush
      if (!annotationFlush.saved) {
        respondWindowClose(false)
        return
      }
      if (!store.htmlVisualEditing && useWorkbenchStore.getState().isDirty) {
        // docx 编辑会话（注册了 leaveGuard）：窗口关闭只是隐藏到托盘，内容并不丢失，
        // 不落盘——保存与否留给用户在退出/切换时的守卫裁决，避免绕过用户意志的静默写盘。
        if (store.htmlEditLeaveGuard) {
          respondWindowClose(true)
          return
        }
        const saved = await useWorkbenchStore.getState().saveActiveFile()
        respondWindowClose(saved.saved)
        return
      }
      respondWindowClose(true)
    })
  }, [])

  if (currentPage === 'quick') {
    return <><QuickPage /><NoteCaptureModal /></>
  }

  if (import.meta.env.DEV && currentPage === 'diagnostics' && DiagnosticsPage) {
    return (
      <Suspense fallback={null}>
        <DiagnosticsPage />
      </Suspense>
    )
  }

  // 显示错误状态
  if (error) {
    return (
      <Layout>
        <div className="flex items-center justify-center h-full">
          <div className="flex flex-col items-center gap-4 text-danger">
            <p>初始化错误: {error}</p>
            <button 
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-surface-elevated rounded hover:bg-surface-active"
            >
              重新加载
            </button>
          </div>
        </div>
      </Layout>
    )
  }

  // 显示加载状态
  if (!isInitialized) {
    return (
      <Layout>
        <div className="flex items-center justify-center h-full">
          <div className="flex flex-col items-center gap-4">
            <div className="w-12 h-12 border-4 border-primary border-t-transparent rounded-full animate-spin"></div>
            <p className="text-fg-muted">正在加载...</p>
          </div>
        </div>
      </Layout>
    )
  }

  // 主页面和总结页面使用 CSS 控制显示/隐藏，避免 webview 重新加载
  // MainPage 在 free 模式下彻底卸载（1.2 灰度替换：解除后台常驻多套 webview 的双份内存开销），
  // 其余模式保持原有「常驻 + CSS 隐藏」避免 webview 重载；切回 task_assignment/debate 时 MainPage
  // 重挂载并按 slots 重新加载，行为与首次进入一致。
  const mainPageMounted = productMode !== 'free_workbench'
  const mainPageVisible =
    currentPage === 'main' && productMode !== 'workbench' && productMode !== 'free_workbench'
  return (
    <Layout>
      {/* MainPage 在非 free 模式下常驻，通过 CSS 控制显示/隐藏；free 模式彻底卸载防双份内存 */}
      {mainPageMounted && (
        <div
          className="h-full"
          style={{ display: mainPageVisible ? 'block' : 'none' }}
        >
          <MainPage onNavigateToSummary={(item) => {
            setInitialSummaryItem(item)
            setCurrentPage('summary')
          }} isActive={mainPageVisible} />
        </div>
      )}

      {/* FreeWorkbenchPage: 自由工作台模式，首次进入后保持挂载（<webview> 零重载前提） */}
      {hasFreeWorkbenchOpened && (
        <div
          className="h-full"
          style={{ display: currentPage === 'main' && productMode === 'free_workbench' ? 'block' : 'none' }}
        >
          <FreeWorkbenchPage isActive={currentPage === 'main' && productMode === 'free_workbench'} />
        </div>
      )}

      {/* WorkbenchPage: 工作台模式，独立容器，避免 ControlBar 污染 */}
      {hasWorkbenchOpened && (
        <div 
          className="h-full" 
          style={{ display: currentPage === 'main' && productMode === 'workbench' ? 'block' : 'none' }}
        >
          <WorkbenchPage isActive={currentPage === 'main' && productMode === 'workbench'} />
        </div>
      )}
      
      {/* SummaryPage 在首次打开后保持挂载，避免重复渲染 */}
      {hasSummaryOpened && (
        <div 
          className="h-full" 
          style={{ display: currentPage === 'summary' ? 'block' : 'none' }}
        >
          <SummaryPage 
            onNavigateBack={() => setCurrentPage('main')} 
            initialHistoryItem={initialSummaryItem}
            isActive={currentPage === 'summary'}
          />
        </div>
      )}

      {/* SettingsPage: 首次进入后保活，切换时只翻转可见性，避免整页重建 */}
      {(hasSettingsOpened || currentPage === 'settings') && (
        <div
          className="h-full"
          style={{ display: currentPage === 'settings' ? 'block' : 'none' }}
          aria-hidden={currentPage !== 'settings'}
        >
          <SettingsPage />
        </div>
      )}

      {/* 历史记录抽屉：渲染在页面容器外，两个页面均可显示 */}
      <HistoryDrawer
        isOpen={isHistoryOpen}
        onClose={() => setHistoryOpen(false)}
        onSelectHistory={(item) => {
          // free_workbench 历史与存量 multi_ai 历史（productMode 为空视为旧多 AI 记录）一律
          // 还原为自由工作台布局，不再依赖当前所处模式；task_assignment/debate 保持 MainPage 槽位链路。
          const shouldRestoreFree =
            item.productMode === 'free_workbench' ||
            !item.productMode ||
            item.productMode === 'multi_ai'
          if (shouldRestoreFree) {
            setHistoryOpen(false)
            setProductMode('free_workbench')
            setCurrentPage('main')
            void restoreHistoryToFreeWorkbench(item)
            return
          }
          // 跨页传递给 MainPage 消费：先切换到主页，再通过 pendingHistoryRestore 恢复
          setHistoryOpen(false)
          setPendingHistoryRestore(item)
          setCurrentPage('main')
        }}
        onSelectSummaryHistory={(item) => {
          // 选中总结历史：导航到总结页并恢复该记录
          setHistoryOpen(false)
          setInitialSummaryItem(item)
          setCurrentPage('summary')
        }}
        onSelectAgentSession={(sessionId) => {
          // 选中 Agent 会话：进入工作台并恢复该会话
          setHistoryOpen(false)
          setCurrentPage('main')
          setProductMode('workbench')
          const workbench = useWorkbenchStore.getState()
          const agentPanelId = workbench.routeKbPanel('agent')
          // 历史跳转语义落在矩阵命中的面板实例上：已有 Agent 面板则聚焦复用
          //（取最近活跃实例），没有则副栏创建；会话键由实例身份派生——
          // 迁移面板继承 'ai'/'ai2' 老键，新建为 kb-panel-{id}。
          if (!agentPanelId) return
          const panel = useWorkbenchStore.getState().kbPanels[agentPanelId]
          const instanceKey = panel?.agentSessionKey ?? `kb-panel-${agentPanelId}`
          const agent = getAgentSessionStore(instanceKey).getState()
          void agent.initListeners()
          const session = agent.sessions.find((s) => s.id === sessionId)
          const normalize = (p?: string | null) =>
            (p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
          const targetCwd = session?.cwd
          if (targetCwd && normalize(targetCwd) !== normalize(workbench.workspacePath)) {
            void workbench.setWorkspaceFolder(targetCwd).then((result) => {
              if (result === 'switched') {
                void agent.resumeSession(sessionId)
              } else if (result !== 'cancelled') {
                // 目录失效时降级为只读回看
                agent.setForeignReview(true)
                void agent.resumeSession(sessionId)
              }
            })
          } else {
            void agent.resumeSession(sessionId)
          }
        }}
      />
      <NoteCaptureModal />
      <SaveReplyToWorkspaceMenu />
    </Layout>
  )
}

// 顶层短路拦截：#toolbar 窗口跳过所有 Store 初始化，实现毫秒级渲染
export default function App(): JSX.Element {
  if (window.location.hash === '#toolbar') {
    return <ToolbarPage />
  }
  return <MainApp />
}
