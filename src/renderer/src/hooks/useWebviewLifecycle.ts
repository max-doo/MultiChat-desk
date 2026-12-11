import { useEffect, useRef, useState, type RefObject } from 'react'
import type { ModelSelector } from '../config/selectors'
import type { WebviewCardRef } from '../components/WebviewCard'
import { generateGetInputTextScript, generateInsertTextScript } from '../utils/webviewScripts'
import { NOTE_CLICK_PREFIX, NOTE_DISMISS_PREFIX } from '../../../shared/types/notes'

// 页面加载诊断（首次加载及后续导航共用）。
const LOAD_TIMEOUT_MS = 30_000

// Electron did-fail-load errorCode 分类集合（基于 Chromium net error）
const NO_NETWORK_CODES = new Set<number>([-106]) // ERR_INTERNET_DISCONNECTED
const DNS_CODES = new Set<number>([-105, -137]) // ERR_NAME_NOT_RESOLVED / ERR_NAME_RESOLUTION_FAILED
const TIMEOUT_CODES = new Set<number>([-118]) // ERR_CONNECTION_TIMED_OUT

type ErrorCategory = 'no_network' | 'dns' | 'timeout' | 'connection'

interface LoadErrorInfo {
  category: ErrorCategory
  icon: string
  title: string
  subtitle: string
  errorCode: number | null
  hostname: string
}

// 从 URL 中提取 hostname，失败时回退为原字符串
function getHostname(urlStr: string): string {
  try {
    return new URL(urlStr).hostname || urlStr
  } catch {
    return urlStr
  }
}

// 判断当前是否离线（渲染层 navigator.onLine）
function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

/**
 * 将 Electron did-fail-load 的 errorCode（或超时场景下的 null）归类为
 * 用户可理解的错误信息。
 * - errorCode === null 表示由 30s 超时计时器触发
 * - errorCode === -3（用户主动取消）应在调用前过滤，不进入本函数
 */
function classifyError(errorCode: number | null, hostname: string): LoadErrorInfo {
  if (errorCode !== null && NO_NETWORK_CODES.has(errorCode) || (errorCode !== null && isOffline())) {
    return { category: 'no_network', icon: 'wifi_off', title: '网络连接已断开', subtitle: '请检查网络后重试', errorCode, hostname }
  }
  if (errorCode !== null && DNS_CODES.has(errorCode)) {
    return { category: 'dns', icon: 'dns', title: '无法解析域名', subtitle: '请检查地址是否正确', errorCode, hostname }
  }
  if (errorCode === null || (errorCode !== null && TIMEOUT_CODES.has(errorCode))) {
    return { category: 'timeout', icon: 'hourglass_empty', title: '页面加载超时', subtitle: '请检查网络或稍后重试', errorCode, hostname }
  }
  return { category: 'connection', icon: 'cloud_off', title: `无法连接到 ${hostname}`, subtitle: `错误码: ${errorCode}`, errorCode, hostname }
}

interface UseWebviewLifecycleParams {
  webviewRef: RefObject<Electron.WebviewTag>
  id: string
  name: string
  url: string
  enabled: boolean
  selectors: ModelSelector | undefined
  expectedUrl?: string
  onWebviewReady?: (webContentsId: number) => void
  /**
   * 休眠快照外部存储（可选）。提供后休眠 URL/草稿/滚动位置读写该适配器而非内部 ref，
   * 快照随 store 持久化，组件卸载重建后仍可恢复（自由工作台 web 面板标签用）。
   * 缺省时完全走原有内部 ref 逻辑，旧调用零回归。
   */
  hibernation?: WebviewHibernationStore
  /**
   * url 响应式模式（可选）：did-navigate/did-navigate-in-page 同步 loadedUrlRef，
   * 使「store 中的 url 变化 → effect 导航」成为安全管道且不回声重载。
   * 仅供导航即状态的通用浏览器类调用方开启；旧调用缺省为 false 零回归。
   */
  reactiveUrl?: boolean
}

export interface WebviewHibernationSnapshot {
  url: string
  draft: string
  scrollY?: number
  hibernated: boolean
}

export interface WebviewHibernationStore {
  /** 读取当前快照（每次调用应返回最新值，实现内用 getState 而非闭包缓存） */
  read: () => WebviewHibernationSnapshot | null
  /** suspend 完成快照采集后写入 */
  write: (snapshot: { url: string; draft: string; scrollY?: number }) => void
  /** resume 收尾时清除休眠态 */
  clear: () => void
  /**
   * 挂载即休眠态时是否允许首个 dom-ready 自动唤醒（可选，缺省 true 零回归）。
   * 预休眠快照态还原场景（超配额）需要保持休眠直到用户点击，由调用方按配额决策。
   */
  shouldAutoResume?: () => boolean
}

type WebviewLifecycleMethods = Pick<WebviewCardRef,
  | 'reload'
  | 'resetToInitial'
  | 'getCurrentUrl'
  | 'loadURL'
  | 'suspend'
  | 'resume'
  | 'isHibernated'
>

/** 页面加载、导航、历史 URL 检查与休眠共享同一组状态和计时器。 */
export function useWebviewLifecycle({
  webviewRef, id, name, url, enabled, selectors, expectedUrl, onWebviewReady, hibernation, reactiveUrl
}: UseWebviewLifecycleParams) {
  const [isLoading, setIsLoading] = useState(true)
  const [isReady, setIsReady] = useState(false)
  const [loadError, updateLoadError] = useState<LoadErrorInfo | null>(null)
  // Webview 监听器在 React 重新渲染前也可能连续触发，同步保留最新错误。
  const loadErrorRef = useRef<LoadErrorInfo | null>(null)
  const setLoadError = (error: LoadErrorInfo | null): void => {
    loadErrorRef.current = error
    updateLoadError(error)
  }
  const expectedUrlRef = useRef(expectedUrl)
  const urlRef = useRef(url)
  expectedUrlRef.current = expectedUrl
  urlRef.current = url
  const [urlMismatch, setUrlMismatch] = useState(false)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  // 跟踪已加载的 URL，避免重复 loadURL
  const loadedUrlRef = useRef<string | null>(null)
  // 用户主动后退/前进的方向标记：用于识别「休眠残留 about:blank 历史条目」并自动跳过。
  // suspend() 的 loadURL('about:blank') 会在 webview 实例存活（Governor 强休/救援链未卸载）
  // 的场景下把 about:blank 压入 session history——唤醒后按后退会先落在空白页，
  // 真实浏览器不存在这种条目。渲染层拿不到 navigationHistory 条目列表（webview tag
  // 无该 API），只能在 did-navigate 落定后识别并链式再跳一步。
  const pendingNavSkipRef = useRef<'back' | 'forward' | null>(null)

  // ── 加载诊断状态 / refs ──
  // elapsedSeconds：用于在 spinner 下方动态显示 "已等待 Ns..."
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  // 页面加载超时计时器
  const loadTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 已等待秒数 interval
  const elapsedIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // 首个真实文档 dom-ready 后置 true 且不回退：此后加载反馈降级为不拦截点击的轻量指示，
  // 页面内容始终保持可见可交互（浏览器语义：导航期间旧内容不被遮挡）。
  // 单向锁存、无回调读取需求，普通 state 即可。
  const [hasShownContent, setHasShownContent] = useState(false)

  // 休眠 URL、输入草稿与恢复互斥标记。
  // hibernation 适配器存在时以 store 快照为唯一事实源（挂载即按快照初始化休眠态）；
  // 缺省时保持原有内部 ref 行为。
  const [isHibernated, setIsHibernated] = useState(() =>
    hibernation ? (hibernation.read()?.hibernated ?? false) : false
  )
  const isHibernatedRef = useRef(isHibernated)
  const hibernatedUrlRef = useRef<string | null>(null)
  const hibernatedDraftRef = useRef<string>('')
  const isResumingRef = useRef(false)
  const unmountedRef = useRef(false)
  // 挂载即休眠态时，等首个 dom-ready（about:blank 附着完成）自动触发 resume
  const autoResumePendingRef = useRef(isHibernated)
  // 适配器缺省时 scrollY 仅落内部 ref（不生效恢复）；适配器存在时随快照写入
  const hibernatedScrollYRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
    }
  }, [])

  useEffect(() => {
    const webview = webviewRef.current
    if (!webview || !enabled || !onWebviewReady) return
    const report = (): void => {
      try {
        const id = webview.getWebContentsId()
        if (id > 0) onWebviewReady(id)
      } catch { /* Webview 尚未附着 */ }
    }
    webview.addEventListener('dom-ready', report)
    report()
    return () => { webview.removeEventListener('dom-ready', report) }
  }, [webviewRef, enabled, onWebviewReady])

  const syncNavigationState = (): void => {
    const webview = webviewRef.current
    if (!webview) return
    try {
      setCanGoBack(webview.canGoBack())
      setCanGoForward(webview.canGoForward())
    } catch {
      setCanGoBack(false)
      setCanGoForward(false)
    }
  }

  // reactiveUrl 模式下将导航落定后的真实 URL 同步进 loadedUrlRef，
  // 防止「用户网页内跳转 → store 元数据回流 url prop → effect 误判变化重复 loadURL」的回声。
  // about:blank/错误页不回写（休眠 suspend 的 about:blank 导航不得污染加载去抖）。
  const syncNavigatedUrl = (): void => {
    if (!reactiveUrl || isHibernatedRef.current) return
    const webview = webviewRef.current
    if (!webview) return
    try {
      const current = webview.getURL() || ''
      if (
        current &&
        current !== 'about:blank' &&
        !current.startsWith('chrome-error://') &&
        !current.startsWith('data:text/html')
      ) {
        loadedUrlRef.current = current
      }
    } catch {
      // webview 未附着时忽略
    }
  }

  // methods 在渲染末期重建；ref 持有最新实例供事件回调（dom-ready 自动唤醒）使用
  const methodsRef = useRef<WebviewLifecycleMethods | null>(null)

  /**
   * 规范化 URL：只保留 origin + pathname，去掉 query/hash。
   * 用于和历史记录的 expectedUrl 比较——query/hash 常含无关参数（ref/utm/continued 等），
   * 直接字符串比较会误判。会话 ID 在 chatgpt/gemini/claude 均在 pathname 中，此规范够用。
   * 若平台会话 ID 位于 query，需为该平台保留对应参数。
   */
  const normalizeUrl = (raw: string): string => {
    if (!raw) return ''
    try {
      const u = new URL(raw)
      return u.origin + u.pathname
    } catch {
      return raw
    }
  }

  // 检测当前 webview URL 是否偏离历史会话页（被重定向到登录页/错误页/别的会话等）。
  // 仅作提醒信号：SPA 正常的 URL normalize 也可能触发不一致，故不静默切换，只设 urlMismatch 供覆盖层提示。
  const checkUrlMismatch = (): void => {
    const expectedUrl = expectedUrlRef.current
    if (!expectedUrl) {
      setUrlMismatch(false)
      return
    }
    const webview = webviewRef.current
    if (!webview) {
      setUrlMismatch(false)
      return
    }
    try {
      const currentUrl = webview.getURL() || ''
      setUrlMismatch(normalizeUrl(currentUrl) !== normalizeUrl(expectedUrl))
    } catch {
      setUrlMismatch(false)
    }
  }

  // ── 加载诊断计时器辅助 ──
  // 清除超时与已等待秒数计时器
  const clearLoadTimers = (): void => {
    if (loadTimeoutRef.current) {
      clearTimeout(loadTimeoutRef.current)
      loadTimeoutRef.current = null
    }
    if (elapsedIntervalRef.current) {
      clearInterval(elapsedIntervalRef.current)
      elapsedIntervalRef.current = null
    }
  }

  // 超时触发：停止 webview、清计时器、设置 timeout 错误覆盖层
  const triggerLoadTimeout = (): void => {
    try { webviewRef.current?.stop() } catch { /* ignore */ }
    clearLoadTimers()
    setIsLoading(false)
    const hostname = getHostname(loadedUrlRef.current || '')
    setLoadError(classifyError(null, hostname))
  }

  // 在 did-start-loading 时启动：已等待秒数 interval + 30s 超时（覆盖首次加载与后续导航）
  const startLoadTimers = (): void => {
    clearLoadTimers()
    setElapsedSeconds(0)
    elapsedIntervalRef.current = setInterval(() => {
      setElapsedSeconds((s) => s + 1)
    }, 1000)
    loadTimeoutRef.current = setTimeout(() => {
      triggerLoadTimeout()
    }, LOAD_TIMEOUT_MS)
  }

  // 主帧加载的统一入口：点亮加载态并武装计时器。
  // 必须在代码控制的导航处（loadURL/reload/goBack 等）主动调用——
  // Electron 明确规定程序化 loadURL() 不发出 did-start-loading，
  // 若只靠事件，首次加载/休眠唤醒/刷新都不会启动超时保护，elapsedSeconds 永远停在 0。
  const beginLoad = (): void => {
    setIsLoading(true)
    startLoadTimers()
  }

  // did-start-loading 是帧树级信号（浏览器转圈语义）：页面内任何 iframe
  // （广告/反爬探测/埋点/登录探针）开始加载都会触发，且在页面加载完成后仍会随时点亮。
  // 仅在主帧确实在加载时才采纳该事件，子帧噪声一律忽略——
  // 否则子帧挂起会让 did-stop-loading 永不到来，表现为"页面已好但遮罩不消"，
  // 30s 后超时兜底还会 stop() 一个健康页面并误报"页面加载超时"。
  const isMainFrameLoading = (): boolean => {
    try {
      return webviewRef.current?.isLoadingMainFrame() === true
    } catch {
      return false
    }
  }

  useEffect(() => {
    const webview = webviewRef.current
    if (!webview || !enabled) return

    // 监听加载事件
    const handleDomReady = (): void => {
      let currentUrl = ''
      try {
        currentUrl = webview.getURL() || ''
      } catch {
        // 忽略获取 URL 异常
      }
      // chrome-error:// / data:text/html：Chromium 把连接/DNS/SSL 等错误直接渲染成内部错误页，
      // 主帧 did-fail-load 不再发出。若不在此主动判定为失败，覆盖层永远不弹（用户只见白屏或 Chromium 自带错误页）。
      if (currentUrl && (currentUrl.startsWith('chrome-error://') || currentUrl.startsWith('data:text/html'))) {
        clearLoadTimers()
        setIsLoading(false)
        const failHost = getHostname(loadedUrlRef.current || currentUrl || '')
        setLoadError({
          category: 'connection',
          icon: 'cloud_off',
          title: `无法连接到 ${failHost}`,
          subtitle: '页面加载失败，请点击重试',
          errorCode: null, // chrome-error 页无 errorCode 透出，null 表示非 did-fail-load 来源
          hostname: failHost
        })
        return
      }
      clearLoadTimers()
      setIsLoading(false)
      setIsReady(true)
      setLoadError(null)
      // 首个真实文档就绪后永久降级加载反馈为轻量指示（about:blank 附着不算内容）。
      if (currentUrl && currentUrl !== 'about:blank') {
        setHasShownContent(true)
      }
      // 不在此处 checkUrlMismatch()：dom-ready 时 SPA 可能仍处于中间重定向 URL，
      // 此刻比较会先误报「URL 与历史不符」、加载完成后再消失，造成覆盖层闪烁。
      // 最终判定交给 handleLoadStop（页面稳定、URL 已落定）。
      syncNavigationState()
      // 挂载即休眠态（hibernation 适配器路径）：首个 dom-ready 证明 webview 已附着，
      // 此刻触发 resume 恢复页面；后续真实页面的 dom-ready 不再重复触发。
      // shouldAutoResume 存在且返回 false 时保持预休眠态（超配额还原），等待用户点击唤醒。
      if (hibernation && autoResumePendingRef.current) {
        autoResumePendingRef.current = false
        if (hibernation.shouldAutoResume && !hibernation.shouldAutoResume()) return
        void methodsRef.current?.resume()
      }
    }

    const handleLoadStart = (): void => {
      // 不在这里清空 setLoadError(null)，防止 did-fail-load 报网络错误后 Chromium 内部尝试跳转错误页时触发 start-loading 导致错误弹窗消失
      // 子帧 iframe 加载触发的转圈不是用户可感知的"页面导航"，直接忽略；
      // 竞态残余（子帧转圈覆盖期间主帧开始导航但没再发事件）仅导致轻量指示缺失，无副作用。
      if (!isMainFrameLoading()) return
      setIsLoading(true)
      startLoadTimers()
    }

    const handleLoadStop = (): void => {
      // 已判定失败（loadError 存在）或仍在 chrome-error:// 残留态时，不清计时器/不改状态，
      // 避免慢速失败路径上 Chromium 先发的中间态 did-stop-loading 把 30s 超时兜底清掉、
      // 以及错误覆盖层被中间态 stop 抢清。
      if (loadErrorRef.current) {
        syncNavigationState()
        return
      }
      try {
        const u = webview.getURL() || ''
        if (u.startsWith('chrome-error://') || u.startsWith('data:text/html')) {
          syncNavigationState()
          return
        }
      } catch {
        // 忽略获取 URL 异常，按正常 stop 处理
      }
      clearLoadTimers()
      setIsLoading(false)
      syncNavigationState()
      // 加载结束、URL 已落定，此时做最终的不匹配判定，避免加载中途的中间 URL 误报闪烁。
      checkUrlMismatch()
    }

    const handleLoadFail = (event: Electron.DidFailLoadEvent): void => {
      if (!event.isMainFrame) return
      if (event.errorCode === -3) {
        // ERR_ABORTED 语义是「这次导航被新导航或取消打断」，不是网络故障（与
        // BrowserUseService 的 did-fail-load 判定一致），不得据此弹错误覆盖层。
        // 休眠 suspend 的 about:blank 与 resume 的 loadURL 互相打断是预期行为。
        if (isHibernatedRef.current || isResumingRef.current) return
        // 已有真实失败结论（DNS/超时/chrome-error 等）：-3 不得抢清它。
        if (loadErrorRef.current) return
        // 新导航仍在进行：保留加载态与 30s 超时兜底，等它落定。
        if (isMainFrameLoading()) return
        // 被打断后主帧已 commit 出真实文档：页面可用，收敛为就绪。
        let currentUrl = ''
        try {
          currentUrl = webview.getURL() || ''
        } catch {
          // 忽略获取 URL 异常，按未 commit 处理
        }
        if (/^https?:\/\//i.test(currentUrl)) {
          clearLoadTimers()
          setIsLoading(false)
          setIsReady(true)
          syncNavigationState()
        }
        // 未 commit 真实文档（about:blank / 错误页残留）：保持加载态与超时兜底，
        // 由 30s 超时或后续 dom-ready 给出结论，不在此处伪造失败。
        return
      }
      clearLoadTimers()
      const errorInfo = {
        errorCode: event.errorCode,
        errorDescription: event.errorDescription,
        validatedURL: event.validatedURL,
        isMainFrame: event.isMainFrame
      }
      console.error(`${name} 加载失败:`, errorInfo)
      setIsLoading(false)
      const failHost = getHostname(event.validatedURL || loadedUrlRef.current || '')
      setLoadError(classifyError(event.errorCode, failHost))
    }

    const handleConsoleMessage = (event: Electron.ConsoleMessageEvent): void => {
      // 原文标注消息由 useSourceAnnotations 处理，不写入平台日志。
      if (event.message.startsWith(NOTE_DISMISS_PREFIX) || event.message.startsWith(NOTE_CLICK_PREFIX)) return
      if (event.message.startsWith('__MM_LOG__:')) {
        console.log(`[${name}] ${event.message.substring(9)}`)
        return
      }

      // 记录所有级别的消息（0=verbose, 1=info, 2=warning, 3=error）
      if (event.level >= 2) { // 只记录警告和错误
        console.log(`[${name}] Level ${event.level}: ${event.message}`)
      }
    }

    const handleRenderProcessGone = (event: Event & Partial<Electron.RenderProcessGoneDetails> & { details?: Partial<Electron.RenderProcessGoneDetails> }): void => {
      const details = event?.details || event
      console.error(`[${name}] 渲染进程崩溃/退出! reason: ${details?.reason || 'unknown'}, exitCode: ${details?.exitCode ?? 'none'}`, details)
      clearLoadTimers()
      setIsLoading(false)
      setLoadError({
        category: 'connection',
        icon: 'error',
        title: '页面渲染进程意外退出',
        subtitle: '点击重试重新加载页面',
        errorCode: -1,
        hostname: getHostname(loadedUrlRef.current || urlRef.current)
      })
    }

    webview.addEventListener('dom-ready', handleDomReady)
    webview.addEventListener('did-start-loading', handleLoadStart)
    webview.addEventListener('did-stop-loading', handleLoadStop)
    webview.addEventListener('did-fail-load', handleLoadFail)
    webview.addEventListener('console-message', handleConsoleMessage)
    webview.addEventListener('render-process-gone', handleRenderProcessGone)
    webview.addEventListener('crashed', handleRenderProcessGone)

    // 监听导航事件
    const handleDidNavigate = (): void => {
      // 不在这里清空 setLoadError(null)，由 handleDomReady、主动 loadURL 或重试操作负责清空
      syncNavigationState()
      // 不在此处 checkUrlMismatch()：did-navigate 在重定向链的每一跳都触发，
      // 中间跳的 URL 与历史 expectedUrl 必然不一致，会触发覆盖层闪烁；
      // 最终 URL 的判定由 handleLoadStop 负责。
      syncNavigatedUrl()
      // 休眠残留的 about:blank 历史条目自动跳过：仅在用户后退/前进落定到空白页时触发，
      // 休眠自身的 about:blank 导航被 isHibernatedRef 门禁排除，唤醒 loadURL 导航非空白不受影响。
      // 链式再跳一步后 did-navigate 再次触发，要么落真页要么继续跳过连续残留。
      if (!isHibernatedRef.current) {
        try {
          if ((webview.getURL() || '') === 'about:blank') {
            const direction = pendingNavSkipRef.current
            if (direction === 'back' && webview.canGoBack()) {
              webview.goBack()
              return
            }
            if (direction === 'forward' && webview.canGoForward()) {
              webview.goForward()
              return
            }
            // 跳到尽头仍是空白：历史已无可跳真页，停在空白呈现唤醒入口即可
            pendingNavSkipRef.current = null
          } else {
            pendingNavSkipRef.current = null
          }
        } catch {
          pendingNavSkipRef.current = null
        }
      }
    }

    const handleDidNavigateInPage = (): void => {
      syncNavigationState()
      checkUrlMismatch()
      syncNavigatedUrl()
    }

    const handleDidFinishLoad = (): void => {
      syncNavigationState()
    }

    webview.addEventListener('did-navigate', handleDidNavigate)
    webview.addEventListener('did-navigate-in-page', handleDidNavigateInPage)

    // 注意：移除了 handleNewWindow 事件监听器
    // 外部链接打开功能由主进程的注入脚本 (openUrl -> __OPEN_LINK__) 和 setWindowOpenHandler 处理
    // 保留 handleNewWindow 会导致重复打开窗口

    // 页面加载完成后检查内容
    webview.addEventListener('did-finish-load', handleDidFinishLoad)

    return () => {
      clearLoadTimers()
      webview.removeEventListener('dom-ready', handleDomReady)
      webview.removeEventListener('did-start-loading', handleLoadStart)
      webview.removeEventListener('did-stop-loading', handleLoadStop)
      webview.removeEventListener('did-fail-load', handleLoadFail)
      webview.removeEventListener('console-message', handleConsoleMessage)
      webview.removeEventListener('render-process-gone', handleRenderProcessGone)
      webview.removeEventListener('crashed', handleRenderProcessGone)
      webview.removeEventListener('did-navigate', handleDidNavigate)
      webview.removeEventListener('did-navigate-in-page', handleDidNavigateInPage)
      webview.removeEventListener('did-finish-load', handleDidFinishLoad)
    }
  }, [webviewRef, enabled, name, id])

  // F3: 使用 loadURL() 主动导航，替代不可靠的 <webview src> 属性
  // Electron <webview> 的 src 属性在冷启动时经常不触发导航，导致页面空白
  useEffect(() => {
    // 休眠期间禁止本 effect 自动唤醒：suspend() 会把 loadedUrlRef 置空，
    // 此后 effect 因任何依赖变化重跑都会越过 loadURL 直接撕毁休眠态。
    // 唤醒统一走 resume()，由它负责 loadURL 与草稿恢复。
    if (isHibernatedRef.current) return
    const webview = webviewRef.current
    if (!webview || !enabled || !url) return
    // URL 没变则跳过
    if (loadedUrlRef.current === url) return

    const doLoad = (): void => {
      try {
        console.log(`[${name}] loadURL: ${url}`)
        loadedUrlRef.current = url
        beginLoad()
        setLoadError(null)
        // loadURL 的加载失败通过 Promise 拒绝返回，外层 try 只捕获同步异常。
        // 错误界面由 did-fail-load 统一处理，避免再触发全局 unhandledrejection。
        void webview.loadURL(url).catch(() => undefined)
      } catch (e) {
        console.error(`[${name}] loadURL failed:`, e)
      }
    }

    // 如果 webview 已挂载（有 getURL 方法），直接加载
    // 否则等一个 tick 让 Electron 完成内部初始化
    if (typeof webview.getURL === 'function') {
      try {
        webview.getURL() // 测试是否已就绪
        doLoad()
      } catch {
        // webview 尚未就绪，等待 did-attach
        const timer = setTimeout(doLoad, 200)
        return () => clearTimeout(timer)
      }
    } else {
      const timer = setTimeout(doLoad, 200)
      return () => clearTimeout(timer)
    }
  }, [webviewRef, url, enabled, name])

  const methods: WebviewLifecycleMethods = {
    reload: (): void => {
      webviewRef.current?.reload()
    },

    resetToInitial: async (): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview) {
        return { success: false, error: 'Webview ref 为空' }
      }

      const clearNavigationState = (): void => {
        setCanGoBack(false)
        setCanGoForward(false)
        try {
          webview.clearHistory()
        } catch {
          // clearHistory 可能在某些情况下失败，忽略错误
        }
      }

      setLoadError(null)
      beginLoad()
      clearNavigationState()
      loadedUrlRef.current = url // 同步 ref，防止 F3 effect 重复导航

      return await new Promise<{ success: boolean; error?: string }>((resolve) => {
        const handleStop = (): void => {
          setIsLoading(false)
          clearNavigationState()
          setTimeout(() => {
            clearNavigationState()
          }, 300)
          cleanup()
          resolve({ success: true })
        }
        const handleFail = (event: Electron.DidFailLoadEvent): void => {
          cleanup()
          if (event?.errorCode === -3) {
            // 用户主动取消：不展示错误覆盖层，直接结束
            resolve({ success: false, error: 'aborted' })
            return
          }
          setIsLoading(false)
          const failHost = getHostname(event?.validatedURL || url)
          setLoadError(classifyError(event?.errorCode ?? null, failHost))
          resolve({ success: false, error: event?.errorDescription || String(event?.errorCode) })
        }
        const cleanup = (): void => {
          webview.removeEventListener('did-stop-loading', handleStop)
          webview.removeEventListener('did-fail-load', handleFail)
        }

        webview.addEventListener('did-stop-loading', handleStop)
        webview.addEventListener('did-fail-load', handleFail)
        try {
          webview.loadURL(url)
        } catch (error) {
          cleanup()
          resolve({ success: false, error: String(error) })
        }
      })
    },

    getCurrentUrl: (): string => {
      return webviewRef.current?.getURL() || ''
    },

    loadURL: (targetUrl: string): void => {
      if (webviewRef.current) {
        loadedUrlRef.current = targetUrl // 同步 ref
        beginLoad()
        webviewRef.current.loadURL(targetUrl)
      }
    },

    /**
     * 休眠 webview：保存输入草稿与当前 URL，然后导航到 about:blank 以释放页面层内存。
     * 决策 D1：必须 loadURL('about:blank') 才真正卸载页面层 V8 堆/DOM，仅靠 className 隐藏不省内存。
     */
    suspend: async (): Promise<{ success: boolean; savedUrl?: string; savedDraft?: string; error?: string }> => {
      const webview = webviewRef.current
      if (!webview) {
        return { success: false, error: 'Webview ref 为空' }
      }
      if (isHibernatedRef.current) {
        return { success: false, error: 'Already hibernated' }
      }

      try {
        let savedDraft = ''
        if (isReady && selectors) {
          try {
            const code = generateGetInputTextScript(selectors)
            const result = await webview.executeJavaScript(code)
            if (result && result.text) {
              savedDraft = result.text
            }
          } catch (e) {
            console.warn(`[${name}] 休眠时保存输入草稿失败:`, e)
          }
        }

        let savedUrl = ''
        try {
          const current = webview.getURL() || ''
          if (
            current &&
            current !== 'about:blank' &&
            !current.startsWith('chrome-error://') &&
            !current.startsWith('data:text/html')
          ) {
            savedUrl = current
          }
        } catch (e) {
          console.warn(`[${name}] 休眠时获取 URL 失败:`, e)
        }
        if (!savedUrl) {
          const fallback = loadedUrlRef.current || url
          savedUrl = fallback && fallback !== 'about:blank' ? fallback : url
        }

        // 通用滚动位置采集（仅 hibernation 适配器路径启用：通用网页需要恢复滚动，
        // AI 聊天平台自身管理滚动钉底，恢复反而会拽动页面，故缺省不采集）
        let savedScrollY: number | undefined
        if (hibernation && isReady) {
          try {
            const scrollResult = await webview.executeJavaScript(
              'window.scrollY || document.documentElement.scrollTop || 0'
            )
            if (typeof scrollResult === 'number' && scrollResult > 0) {
              savedScrollY = Math.round(scrollResult)
            }
          } catch {
            // 页面已销毁或不可执行时忽略，快照退化为仅 URL
          }
        }

        // 先保存状态再导航，避免导航事件回调读到已清空的状态
        if (hibernation) {
          hibernation.write({ url: savedUrl, draft: savedDraft, scrollY: savedScrollY })
        } else {
          hibernatedUrlRef.current = savedUrl
          hibernatedDraftRef.current = savedDraft
          hibernatedScrollYRef.current = savedScrollY
        }

        // 真卸载页面层：导航到 about:blank 释放 V8 堆/DOM（D1）
        try {
          // loadURL 的竞态失败（导航被打断/页面正卸载）经 promise 拒绝返回；
          // 该路径无用户可感知的错误态，吞掉拒绝避免全局 unhandledrejection。
          void webview.loadURL('about:blank').catch(() => undefined)
        } catch (e) {
          console.warn(`[${name}] 休眠时导航到 about:blank 失败:`, e)
        }

        isHibernatedRef.current = true
        setIsHibernated(true)
        // 休眠后页面层已卸载，loadedUrlRef 置空，唤醒时由 resume 重新 loadURL
        loadedUrlRef.current = null

        console.log(`[${name}] Webview 已休眠:`, {
          url: savedUrl,
          draftLength: savedDraft.length,
        })

        return { success: true, savedUrl, savedDraft }
      } catch (error) {
        console.error(`[${name}] 休眠失败:`, error)
        return { success: false, error: String(error) }
      }
    },

    resume: async (): Promise<{ success: boolean; error?: string }> => {
      const webview = webviewRef.current
      if (!webview) {
        return { success: false, error: 'Webview ref 为空' }
      }
      if (!isHibernatedRef.current) {
        return { success: false, error: 'Not hibernated' }
      }
      if (isResumingRef.current) {
        return { success: false, error: 'Already resuming' }
      }

      isResumingRef.current = true

      try {
        isHibernatedRef.current = false
        setIsHibernated(false)
        beginLoad()
        setIsReady(false)
        const snapshot = hibernation?.read() ?? null
        const targetUrl = snapshot?.url || hibernatedUrlRef.current || url
        const draftToRestore = snapshot?.draft ?? hibernatedDraftRef.current
        const scrollYToRestore = snapshot?.scrollY ?? hibernatedScrollYRef.current

        console.log(`[${name}] Webview 恢复中:`, targetUrl)

        // 同步 ref，防止 F3 的 loadURL effect 因 loadedUrlRef 为 null 而重复导航
        loadedUrlRef.current = targetUrl
        // loadURL 拒绝由 did-fail-load 链路统一呈现，避免 unhandledrejection
        void webview.loadURL(targetUrl).catch(() => undefined)

        // 通用滚动恢复（仅适配器路径会产出 scrollY；内部 ref 路径恒为 undefined 自动跳过）。
        // 轮询执行 scrollTo：SPA 内容渐高时需要多次到达目标；位置已接近或页面不够高时提前收尾。
        if (typeof scrollYToRestore === 'number' && scrollYToRestore > 0) {
          void (async (): Promise<void> => {
            for (let attempt = 0; attempt < 12; attempt++) {
              await new Promise((resolve) => setTimeout(resolve, 700))
              if (unmountedRef.current || !webviewRef.current || webviewRef.current !== webview) return
              if (isHibernatedRef.current) return
              try {
                const result = await webview.executeJavaScript(`(function(){
                  var target = ${scrollYToRestore};
                  window.scrollTo(0, target);
                  var cur = window.scrollY || document.documentElement.scrollTop || 0;
                  var max = Math.max(0, (document.documentElement.scrollHeight || 0) - window.innerHeight);
                  return Math.abs(cur - target) < 4 || cur >= max - 1;
                })()`)
                if (result === true) return
              } catch {
                return
              }
            }
          })()
        }

        // 等待输入框出现并恢复草稿，然后才完成唤醒，避免新注入覆盖草稿。
        // 无草稿、无选择器或选择器无输入框候选时跳过等待——此时轮询永不成功，纯属死等。
        if (draftToRestore && selectors && selectors.textarea.length > 0) {
          let restored = false
          for (let attempt = 0; attempt < 30; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 1000))
            if (unmountedRef.current || !webviewRef.current || webviewRef.current !== webview) break
            try {
              const code = generateInsertTextScript(draftToRestore, id, selectors)
              const result = await webview.executeJavaScript(code)
              if (result?.success) {
                restored = true
                break
              }
            } catch (e) {
              if (attempt === 29) {
                console.warn(`[${name}] 恢复输入草稿失败:`, e)
              }
            }
          }
          if (unmountedRef.current) {
            return { success: false, error: 'Unmounted' }
          }
          if (!restored) {
            // 草稿恢复超时不得回滚休眠状态：loadURL 已经发出、页面正在加载，
            // 回滚 isHibernatedRef 会造成"页面已醒但 UI/状态仍休眠"的撕裂。
            // 草稿丢失仅降级为告警，唤醒本身视为完成。
            console.warn(`[${name}] 恢复输入草稿超时`)
          }
        }

        // 仅当休眠期间没有被并发 suspend() 写入新快照时才清空，
        // 防止 resume 收尾把下一次休眠保存的 URL/草稿误抹。
        if (!isHibernatedRef.current) {
          if (hibernation) {
            hibernation.clear()
          } else {
            hibernatedUrlRef.current = null
            hibernatedDraftRef.current = ''
            hibernatedScrollYRef.current = undefined
          }
        }

        return { success: true }
      } catch (error) {
        console.error(`[${name}] 唤醒失败:`, error)
        return { success: false, error: String(error) }
      } finally {
        isResumingRef.current = false
      }
    },

    isHibernated: (): boolean => {
      return isHibernatedRef.current
    }
  }
  methodsRef.current = methods

  // 单独刷新当前 webview 窗口
  const handleRefresh = () => {
    clearLoadTimers()
    setLoadError(null)
    setUrlMismatch(false)
    beginLoad()
    webviewRef.current?.reload()
  }

  // 错误覆盖层“重试”：清除错误并重新加载（保持首次加载超时保护）
  const handleRetry = (): void => {
    clearLoadTimers()
    setLoadError(null)
    setUrlMismatch(false)
    beginLoad()
    webviewRef.current?.reload()
  }

  // 加载中“取消”：手动触发超时错误展示
  const handleCancelLoad = (): void => {
    triggerLoadTimeout()
  }

  const handleGoBack = () => {
    const webview = webviewRef.current
    if (!webview) return
    setLoadError(null)
    if (webview.canGoBack()) {
      pendingNavSkipRef.current = 'back'
      beginLoad()
      webview.goBack()
    }
  }

  const handleGoForward = () => {
    const webview = webviewRef.current
    if (!webview) return
    setLoadError(null)
    if (webview.canGoForward()) {
      pendingNavSkipRef.current = 'forward'
      beginLoad()
      webview.goForward()
    }
  }

  const startNewConversation = () => {
    const webview = webviewRef.current
    if (!webview) return
    const newUrl = selectors?.newConversationUrl
    if (!newUrl) return
    setLoadError(null)
    beginLoad()
    webview.loadURL(newUrl)
  }

  return {
    isLoading, isReady, loadError, urlMismatch, canGoBack, canGoForward,
    elapsedSeconds, isHibernated, hasShownContent, methods,
    handleRefresh, handleRetry, handleCancelLoad, handleGoBack, handleGoForward,
    startNewConversation,
    /** 挂载即休眠态时，首个 dom-ready 自动唤醒是否仍在等待中（区分新旧实例，供上层救援逻辑用） */
    isAutoResumePending: (): boolean => autoResumePendingRef.current
  }
}
