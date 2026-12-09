// 浏览器面板单标签 webview 实体
//
// 职责：
// - 持有一个 <webview>（persist:shared 共享登录态），经 useWebviewLifecycle 管理加载/错误/休眠；
// - hibernation 适配器把休眠快照读写直接落到 freeWorkbenchStore 的 FreeWebTab（唯一事实源）；
// - reactiveUrl 模式：store 的 url 是唯一导航入口，did-navigate 回流不回声重载；
// - 页面 title/url 变化实时同步回 store（about:blank/错误页不污染元数据）。
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import type { FreeWebTab } from '../../../../../shared/types/freeWorkbench'
import { registerBrowserUsePane, unregisterBrowserUsePane } from '../../../services/browserUseBridge'
import {
  useWebviewLifecycle,
  type WebviewHibernationStore
} from '../../../hooks/useWebviewLifecycle'
import { AppIcon } from '../../icons/AppIcon'
import WebviewFindBar from '../../WebviewFindBar'
import ExternalAuthOverlay from '../../ExternalAuthOverlay'
import { useWebTabStoreBinding } from './webTabStoreContext'
import AgentControlOverlay, { type AgentControlCursorState } from './AgentControlOverlay'
import type { AgentCursorKind } from './agentCursorSvg'
import {
  consumeBrowserNavigation,
  markBrowserNavigation
} from '../../../services/browserHistoryBridge'
import {
  registerCaptureContext,
  unregisterCaptureContext
} from '../../../utils/annotationCaptureContext'
import { useAppStore } from '../../../store/appStore'
import {
  BROWSER_HISTORY_GESTURE_INSTALL_SCRIPT,
  BROWSER_HISTORY_GESTURE_QUERY_SCRIPT
} from '../../../../../shared/utils/webviewScripts'

function isGoogleAuthUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    if (host === 'accounts.google.com' || host === 'accounts.youtube.com' || host === 'myaccount.google.com') {
      return true
    }
    if (!host.endsWith('.google.com')) return false
    return (
      parsed.pathname.startsWith('/accounts') ||
      parsed.pathname.startsWith('/signin') ||
      parsed.pathname.startsWith('/ServiceLogin') ||
      parsed.pathname.startsWith('/v3/signin')
    )
  } catch {
    return false
  }
}

export interface FreeWebTabNavState {
  canGoBack: boolean
  canGoForward: boolean
  isLoading: boolean
}

export interface FreeWebTabViewHandle {
  reload: () => void
  /** 停止加载（地址栏加载期「停止」按钮与 F5 停止语义） */
  stop: () => void
  /** 强制刷新（忽略缓存，Ctrl+F5/Shift+F5/Ctrl+Shift+R） */
  reloadIgnoringCache: () => void
  /** 打开/关闭开发者工具（F12 语义：已开则关闭，未开则 detach 打开） */
  toggleDevTools: () => void
  /** 标签静音写入（webContents 级）；LRU 卸载重建后由 dom-ready 重放恢复 */
  setAudioMuted: (muted: boolean) => void
  isAudioMuted: () => boolean
  goBack: () => void
  goForward: () => void
  suspend: () => Promise<{ success: boolean; error?: string }>
  resume: () => Promise<{ success: boolean; error?: string }>
  isHibernated: () => boolean
  /** 页面当前是否在发声（休眠豁免判定）；webview 未附着/已销毁时返回 false */
  isAudible: () => boolean
  /** 首个 dom-ready 自动唤醒是否仍在等待（true 表示新挂载实例，救援逻辑不得重复介入） */
  isAutoResumePending: () => boolean
  getCurrentUrl: () => string
  /** 打开页内查找框（Ctrl+F 焦点路由通道）；页面未就绪或休眠时为空操作 */
  openFindBar: () => void
}

interface FreeWebTabViewProps {
  paneId: string
  tab: FreeWebTab
  visible: boolean
  onNavStateChange: (tabId: string, state: FreeWebTabNavState) => void
  onFaviconChange: (tabId: string, favicon: string | null) => void
  /** 发声状态回流（标签条喇叭图标）；仅在状态翻转时触发 */
  onAudibleChange?: (tabId: string, audible: boolean) => void
  /** webContentsId 就绪上报：面板层据此登记 browser 类型并建立链接路由映射 */
  onWebviewReady?: (tabId: string, webContentsId: number) => void
}

const FreeWebTabView = forwardRef<FreeWebTabViewHandle, FreeWebTabViewProps>(
  ({ paneId, tab, visible, onNavStateChange, onFaviconChange, onAudibleChange, onWebviewReady }, ref) => {
    const binding = useWebTabStoreBinding(paneId)
    const webviewRef = useRef<Electron.WebviewTag>(null)
    const findBarApiRef = useRef<{ open: () => void; close: () => void } | null>(null)

    const handleWebviewReady = useCallback(
      (webContentsId: number): void => {
        onWebviewReady?.(tab.id, webContentsId)
      },
      [onWebviewReady, tab.id]
    )

    // 浏览器型面板登记：本标签 webview 的外链必须留在面板内导航（用户实证诉求），
    // 与 AI 平台面板的"外链去系统浏览器"语义严格区分。
    // 组件卸载时统一回退登记为 ai：此时 guest webContents 随之销毁，回退只是防御性兜底，
    // 防止 LRU 温备等极端场景下 wcId 复用窗口期内残留错误类型。登记失败仅降级为旧行为。
    const registeredWcIdsRef = useRef<Set<number>>(new Set())
    useEffect(() => {
      const registry = registeredWcIdsRef.current
      return () => {
        for (const wcId of registry) {
          void window.api.registerWebviewType(wcId, 'ai').catch(() => undefined)
          unregisterCaptureContext(wcId)
        }
        registry.clear()
      }
    }, [])


    // ── browser-use 目标注册表（契约第三节）──
    // 与 registerWebviewType 共生的第二套登记：registerWebviewType 决定外链路由语义，
    // browseruse 注册表决定 Agent 可感知/操作的目标清单，两套独立互不干扰。
    // 登记时机与去重：dom-ready 链上 wcId 不变时只登记一次；渲染进程崩溃重建后
    // wcId 变化，此时换绑登记（旧 wcId 随之失效，注销由 main 侧/卸载兜底）。
    //
    // 可见性门控（多标签歧义修复）：同一 paneId 下活跃+温备标签各自持有实体 webview，
    // 全部登记会让 main 注册表出现同 paneId 多个 wcId，目标解析必然报歧义，
    // 甚至把 Agent 引导到用户看不到的非活跃标签页。
    // 登记只在标签可见（活跃标签）时生效；失活即注销，回切重新登记。
    // 休眠不注销的既有语义保留——休眠的是活跃标签本身（用户可见的目标仍是它）。
    const browserUseWcIdRef = useRef<number | null>(null)
    const browserUseRegisteredRef = useRef(false)
    const registerForBrowserUse = useCallback(
      (wcId: number): void => {
        if (browserUseRegisteredRef.current) return
        browserUseRegisteredRef.current = true
        // 契约最小实现：注册时携带当前 url（后续导航 main 侧可从 webContents 实时读取）。
        // url 取绑定 store 最新值而非闭包 tab.url——回流可能领先于渲染提交；
        // 经 binding.reader 读取天然兼容 kb 槽位（kb paneId 在 freeWorkbenchStore 中不存在）。
        const pane = binding.reader.getPane()
        const liveTab = pane?.tabs.find((t) => t.id === tab.id)
        // store 读不到时给空串：main 侧 did-navigate 会实时同步 url，注册初值只是引导
        registerBrowserUsePane(paneId, wcId, liveTab?.url || '')
      },
      [binding, paneId, tab.id]
    )
    const unregisterForBrowserUse = useCallback(
      (wcId: number): void => {
        if (!browserUseRegisteredRef.current) return
        browserUseRegisteredRef.current = false
        unregisterBrowserUsePane(paneId, wcId)
      },
      [paneId]
    )
    // 可见性转换驱动登记/注销：webContents 生命周期与组件挂载解耦（温备标签
    // 实体存活但不可见），必须用 effect 跟随 visible prop 而非挂载时机。
    useEffect(() => {
      const wcId = browserUseWcIdRef.current
      if (wcId === null) return
      if (visible) {
        registerForBrowserUse(wcId)
      } else {
        unregisterForBrowserUse(wcId)
      }
    }, [visible, registerForBrowserUse, unregisterForBrowserUse])
    useEffect(() => {
      return () => {
        // webview 元素销毁（含 LRU 真卸载、标签关闭、面板关闭）即注销注册表目标；
        // 休眠导航 about:blank 不注销——guest webContents 仍存活，目标保持有效。
        const wcId = browserUseWcIdRef.current
        if (wcId !== null) {
          browserUseRegisteredRef.current = false
          unregisterBrowserUsePane(paneId, wcId)
          browserUseWcIdRef.current = null
        }
      }
    }, [paneId])

    // 休眠快照适配器：读写直落面板绑定的 store（7.2(1) 快照上提的唯一事实源）。

    // read/write 内一律 getState() 取最新，避免闭包缓存陈旧数据。
    const hibernation = useMemo<WebviewHibernationStore>(
      () => ({
        read: () => {
          const pane = binding.reader.getPane()
          if (!pane) return null
          const current = pane.tabs.find((t) => t.id === tab.id)
          if (!current) return null
          return {
            url: current.hibernatedSnapshot?.url || current.url,
            draft: '',
            scrollY: current.hibernatedSnapshot?.scrollY,
            hibernated: current.isHibernated === true
          }
        },
        write: (snapshot) => {
          binding.actions.webSetTabHibernation(tab.id, true, {
            url: snapshot.url,
            scrollY: snapshot.scrollY
          })
        },
        clear: () => {
          binding.actions.webSetTabHibernation(tab.id, false, null)
        }
      }),
      [binding, tab.id]
    )

    const {
      isLoading,
      loadError,
      canGoBack,
      canGoForward,
      elapsedSeconds,
      isHibernated,
      hasShownContent,
      methods,
      isAutoResumePending,
      handleRefresh,
      handleRetry,
      handleGoBack,
      handleGoForward
    } = useWebviewLifecycle({
      webviewRef,
      id: `${paneId}-${tab.id}`,
      // 日志名保持稳定（含域名会随导航变化导致事件 effect 反复重挂）
      name: `free-web-${tab.id}`,
      url: tab.url,
      enabled: true,
      selectors: undefined,
      hibernation,
      reactiveUrl: true,
      onWebviewReady: (wcId: number) => {
        registeredWcIdsRef.current.add(wcId)
        void window.api.registerWebviewType(wcId, 'browser').catch(() => undefined)
        // 采集上下文登记：文档工作台内嵌的浏览器面板属于工作台宿主，
        // 否则 captureContextOf 落回 'global'，「摘录为文档」在划词菜单被静默裁剪。
        registerCaptureContext(
          wcId,
          useAppStore.getState().productMode === 'workbench' ? 'workbench' : 'global'
        )
        // browser-use 登记：wcId 不变则幂等跳过（dom-ready 每次导航都触发 report）；
        // wcId 变化（崩溃重建）则先注销旧绑定再登记新目标。
        const prevWcId = browserUseWcIdRef.current
        if (prevWcId !== wcId) {
          if (prevWcId !== null) {
            browserUseRegisteredRef.current = false
            unregisterBrowserUsePane(paneId, prevWcId)
          }
          browserUseWcIdRef.current = wcId
          // 可见性门控：仅活跃可见标签登记（多标签歧义修复，见上方注释）
          if (visible) {
            browserUseRegisteredRef.current = false
            registerForBrowserUse(wcId)
          }
        }
        handleWebviewReady(wcId)
      }
    })

    useImperativeHandle(
      ref,
      () => ({
        reload: handleRefresh,
        stop: () => {
          try {
            webviewRef.current?.stop()
          } catch {
            // webview 未附着/销毁竞态静默降级
          }
        },
        reloadIgnoringCache: () => {
          try {
            webviewRef.current?.reloadIgnoringCache()
          } catch {
            // 同上
          }
        },
        toggleDevTools: () => {
          try {
            const webview = webviewRef.current
            if (!webview) return
            if (webview.isDevToolsOpened()) {
              webview.closeDevTools()
            } else {
              webview.openDevTools()
            }
          } catch {
            // 同上
          }
        },
        setAudioMuted: (muted: boolean) => {
          try {
            webviewRef.current?.setAudioMuted(muted)
          } catch {
            // 同上
          }
        },
        isAudioMuted: () => {
          try {
            return webviewRef.current?.isAudioMuted() === true
          } catch {
            return false
          }
        },
        goBack: handleGoBack,
        goForward: handleGoForward,
        suspend: async () => methods.suspend(),
        resume: async () => methods.resume(),
        isHibernated: () => methods.isHibernated(),
        isAudible: () => {
          try {
            return webviewRef.current?.isCurrentlyAudible() === true
          } catch {
            return false
          }
        },
        isAutoResumePending: () => isAutoResumePending(),
        getCurrentUrl: () => methods.getCurrentUrl(),
        openFindBar: () => {
          // 休眠中先唤醒再开查找——查找对象已不存在，唤醒后由用户再次触发更符合直觉；
          // 这里只做纯打开动作，唤醒引导交给覆盖层按钮。
          findBarApiRef.current?.open()
        }
      }),
      [methods, isAutoResumePending, handleRefresh, handleGoBack, handleGoForward]
    )

    const handleFindBarExpose = useCallback(
      (api: { open: () => void; close: () => void } | null): void => {
        findBarApiRef.current = api
      },
      []
    )

    // 导航状态上报（地址栏按钮态）
    useEffect(() => {
      onNavStateChange(tab.id, { canGoBack, canGoForward, isLoading })
    }, [tab.id, canGoBack, canGoForward, isLoading, onNavStateChange])

    // 页面缩放（Chrome 阶梯）：zoomFactor 为 webContents 级属性，同 webContents 跨导航
    // 自然保留，但 LRU 卸载/休眠重建后是全新实例，dom-ready 时必须重放；
    // store 是唯一事实源（跨 host 重置已在 store 层处理）。
    useEffect(() => {
      const webview = webviewRef.current
      if (!webview) return
      const zoomFactor = tab.zoomFactor ?? 1
      const applyZoom = (): void => {
        try {
          if (Math.abs(webview.getZoomFactor() - zoomFactor) > 0.001) {
            webview.setZoomFactor(zoomFactor)
          }
        } catch {
          // webview 尚未附着时静默跳过，dom-ready 后重试
        }
      }
      applyZoom()
      webview.addEventListener('dom-ready', applyZoom)
      return () => {
        webview.removeEventListener('dom-ready', applyZoom)
      }
    }, [tab.id, tab.zoomFactor])

    // 标签静音重放（与缩放同一模型）：webContents 级状态随 LRU 卸载/休眠重建丢失，
    // store 快照是唯一事实源——值变化时立即应用 + 每次 dom-ready 重放。
    useEffect(() => {
      const webview = webviewRef.current
      if (!webview) return
      const muted = tab.audioMuted === true
      const applyMuted = (): void => {
        try {
          if (webview.isAudioMuted() !== muted) {
            webview.setAudioMuted(muted)
          }
        } catch {
          // webview 尚未附着时静默跳过，dom-ready 后重试
        }
      }
      applyMuted()
      webview.addEventListener('dom-ready', applyMuted)
      return () => {
        webview.removeEventListener('dom-ready', applyMuted)
      }
    }, [tab.id, tab.audioMuted])

    // ── 悬停链接预览（P0-5）：update-target-url 驱动左下角单行胶囊。
    // 网址非空即时显示；变空后延迟 120ms 隐藏，避免在相邻链接间移动时闪烁。
    const [hoverTargetUrl, setHoverTargetUrl] = useState('')
    const hoverHideTimerRef = useRef<number | null>(null)
    useEffect(() => {
      const webview = webviewRef.current
      if (!webview) return
      const onUpdateTargetUrl = (event: Event): void => {
        const raw = (event as { url?: string }).url ?? ''
        if (raw) {
          if (hoverHideTimerRef.current !== null) {
            window.clearTimeout(hoverHideTimerRef.current)
            hoverHideTimerRef.current = null
          }
          let display = raw
          try {
            display = decodeURIComponent(raw)
          } catch {
            // 非法百分号序列时展示原文
          }
          setHoverTargetUrl(display)
        } else if (hoverHideTimerRef.current === null) {
          hoverHideTimerRef.current = window.setTimeout(() => {
            hoverHideTimerRef.current = null
            setHoverTargetUrl('')
          }, 120)
        }
      }
      webview.addEventListener('update-target-url', onUpdateTargetUrl)
      return () => {
        webview.removeEventListener('update-target-url', onUpdateTargetUrl)
        if (hoverHideTimerRef.current !== null) {
          window.clearTimeout(hoverHideTimerRef.current)
          hoverHideTimerRef.current = null
        }
      }
    }, [tab.id])
    // 标签不可见/休眠/加载出错时不显示胶囊（规格：仅正常浏览态呈现）
    const showHoverPreview =
      Boolean(hoverTargetUrl) && visible && !isHibernated && !loadError

    // 浏览器历史：导航代次用于把晚到标题/favicon 绑定到正确页面；
    // Agent 抑制标记只在确认的用户导航后解除。
    const historyEpochRef = useRef(0)
    const historyRecordedEpochRef = useRef(-1)
    const historyRecordedUrlRef = useRef('')
    const historyRecordedPageUrlRef = useRef('')
    const historyTimerRef = useRef<number | null>(null)
    const historyPendingRef = useRef<{ epoch: number; url: string } | null>(null)
    const agentHistorySuppressedRef = useRef(false)
    const historyFaviconMetaRef = useRef<((favicon: string) => void) | null>(null)
    const historyFaviconHintRef = useRef<{ origin: string; source: string } | null>(null)

    // 页面元数据回流 store：url/title 以真实落定页为准，about:blank（休眠导航）与
    // chrome-error 内部错误页不写回，避免污染可恢复 URL。
    useEffect(() => {
      const webview = webviewRef.current
      if (!webview) return
      let disposed = false
      const sync = (): void => {
        if (disposed) return
        try {
          const currentUrl = webview.getURL() || ''
          if (
            !currentUrl ||
            currentUrl === 'about:blank' ||
            currentUrl.startsWith('chrome-error://') ||
            currentUrl.startsWith('data:text/html')
          ) {
            return
          }
          let title = ''
          try {
            title = webview.getTitle() || ''
          } catch {
            title = ''
          }
          binding.actions.webUpdateTabMeta(tab.id, {
            url: currentUrl,
            title
          })
        } catch {
          // webview 未附着时忽略
        }
      }
      webview.addEventListener('did-navigate', sync)
      webview.addEventListener('did-navigate-in-page', sync)
      webview.addEventListener('page-title-updated', sync)
      webview.addEventListener('dom-ready', sync)
      return () => {
        disposed = true
        webview.removeEventListener('did-navigate', sync)
        webview.removeEventListener('did-navigate-in-page', sync)
        webview.removeEventListener('page-title-updated', sync)
        webview.removeEventListener('dom-ready', sync)
      }
    }, [paneId, tab.id, binding])

    // favicon 采集：写回标签元数据并随面板快照持久化，重启/休眠标签可直接展示
    useEffect(() => {
      const webview = webviewRef.current
      if (!webview) return
      const onFavicon = (event: Event): void => {
        const favicons = (event as { favicons?: string[] }).favicons
        if (Array.isArray(favicons) && favicons.length > 0) {
          onFaviconChange(tab.id, favicons[0])
          historyFaviconMetaRef.current?.(favicons[0])
        }
      }
      // page-favicon-updated 在部分站点/SPA 上不触发或仅给低分辨率图标，
      // dom-ready / did-stop-loading 后用 DOM 查询兜底（<link> 元素本身未跨域，.href 读取不受限）。
      const queryFaviconFromDom = (): void => {
        try {
          const epochAtQuery = historyEpochRef.current
          const urlAtQuery = webview.getURL() || ''
          if (!urlAtQuery.startsWith('http') || isGoogleAuthUrl(urlAtQuery)) return
          void webview
            .executeJavaScript(
              `(() => {
                const sel = document.querySelector(
                  'link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"], link[rel~="icon"]'
                )
                return sel ? sel.href : null
              })()`,
              true
            )
            .then((href: unknown) => {
              if (
                typeof href === 'string' &&
                href &&
                historyEpochRef.current === epochAtQuery &&
                (webview.getURL() || '') === urlAtQuery
              ) {
                onFaviconChange(tab.id, href)
                historyFaviconMetaRef.current?.(href)
              }
            })
            .catch(() => undefined)
        } catch {
          // webview 未附着时忽略
        }
      }
      webview.addEventListener('dom-ready', queryFaviconFromDom)
      webview.addEventListener('did-stop-loading', queryFaviconFromDom)
      webview.addEventListener('did-navigate-in-page', queryFaviconFromDom)
      webview.addEventListener('page-favicon-updated', onFavicon)
      return () => {
        webview.removeEventListener('dom-ready', queryFaviconFromDom)
        webview.removeEventListener('did-stop-loading', queryFaviconFromDom)
        webview.removeEventListener('did-navigate-in-page', queryFaviconFromDom)
        webview.removeEventListener('page-favicon-updated', onFavicon)
      }
    }, [tab.id, onFaviconChange])

    // 发声检测：标签条喇叭图标的唯一数据源。
    // 不用 media-started-playing/media-paused 计数的原因：这两个事件按每个媒体元素
    // 逐次派发且无配对关系（多音源时一次 pause 不代表停止发声），且不含静音信息。
    // isCurrentlyAudible() 以 webContents 实际发声为准，天然聚合多音源/静音/导航；
    // 但音量开响与暂停的翻转瞬间 Chromium 端发声状态更新略有延迟，
    // 故用「media 事件即时复查 + 短延迟补查 + 1s 轮询兜底」三段式收敛：
    // 跨文档导航、休眠导航 about:blank、LRU 卸载重建均无需专门清理，轮询自动归零。
    useEffect(() => {
      if (!onAudibleChange) return
      const webview = webviewRef.current
      if (!webview) return
      let disposed = false
      let lastReported = false
      const readAudible = (): boolean => {
        try {
          return webview.isCurrentlyAudible() === true
        } catch {
          return false
        }
      }
      const check = (): void => {
        if (disposed) return
        const audible = readAudible()
        if (audible !== lastReported) {
          lastReported = audible
          onAudibleChange(tab.id, audible)
        }
      }
      const onMediaEvent = (): void => {
        check()
        // 发声状态翻转滞后于 media 事件一拍（典型 <300ms），补一次短延迟复查
        window.setTimeout(check, 350)
      }
      const intervalId = window.setInterval(check, 1000)
      webview.addEventListener('media-started-playing', onMediaEvent)
      webview.addEventListener('media-paused', onMediaEvent)
      check()
      return () => {
        disposed = true
        window.clearInterval(intervalId)
        webview.removeEventListener('media-started-playing', onMediaEvent)
        webview.removeEventListener('media-paused', onMediaEvent)
        if (lastReported) onAudibleChange(tab.id, false)
      }
    }, [tab.id, onAudibleChange])

    // ── Agent 控制遮罩（browser-use 演出层，AgentControlOverlay 集成）──
    // 事件均为 wcId 寻址：仅本标签 webview 的 wcId 匹配才驱动演出。
    // - overlay-state active 上升沿开启演出并复位「用户接管」标记（新一轮控制会话）；
    // - 用户点接管按钮/Esc 只是本地隐藏遮罩（released 置位），main 不感知也不受影响，
    //   同一控制会话内的后续 cursor-move 不再重新点亮遮罩——这正是「退出接管」的语义；
    // - control 结束（active:false）时复位 released 并清指针。
    const [overlayActive, setOverlayActive] = useState(false)
    const [overlayCursor, setOverlayCursor] = useState<AgentControlCursorState | null>(null)
    const overlayReleasedRef = useRef(false)
    // 最近一次 overlay-state 的 active 值：用于识别控制会话上升沿（false→true）。
    // 用户接管后 main 侧 active 仍为 true，同会话内重复 true 不算上升沿；
    // 若 main 在批次间广播过 false，下一批 true 重新点亮遮罩（「下次动作重新激活」）。
    const overlayWasActiveRef = useRef(false)

    useEffect(() => {
      const unsubscribe = window.api.onBrowserUseOverlayState(({ wcId, active }) => {
        if (browserUseWcIdRef.current === null || wcId !== browserUseWcIdRef.current) return
        if (active && !overlayWasActiveRef.current) {
          // 新控制会话上升沿：复位接管标记，演出重新对用户可见
          overlayReleasedRef.current = false
        }
        if (active) agentHistorySuppressedRef.current = true
        overlayWasActiveRef.current = active
        setOverlayActive(active)
        if (!active) setOverlayCursor(null)
      })
      return unsubscribe
    }, [])

    useEffect(() => {
      const unsubscribe = window.api.onBrowserUseNavigationIntent(({ wcId }) => {
        if (browserUseWcIdRef.current === null || wcId !== browserUseWcIdRef.current) return
        agentHistorySuppressedRef.current = true
        markBrowserNavigation(paneId, tab.id, 'agent')
      })
      return unsubscribe
    }, [paneId, tab.id])

    useEffect(() => {
      const unsubscribe = window.api.onBrowserUseCursorMove(({ wcId, x, y, vw, kind }) => {
        if (browserUseWcIdRef.current === null || wcId !== browserUseWcIdRef.current) return
        if (overlayReleasedRef.current) return
        // 契约换算：scale = webview 元素 CSS 宽度 / vw（x/y 为页面视口 CSS 像素）。
        // vh 按同一 scale 推导纵向（main 侧 vw/vh 等比实测，单 scale 即契约约定）。
        const webview = webviewRef.current
        if (!webview || vw <= 0) return
        const elementWidth = webview.clientWidth
        if (elementWidth <= 0) return // 隐藏/未排布时不产出坐标
        const scale = elementWidth / vw
        setOverlayCursor({ x: x * scale, y: y * scale, kind: kind as AgentCursorKind })
      })
      return unsubscribe
    }, [])

    const handleOverlayRelease = useCallback((): void => {
      overlayReleasedRef.current = true
      setOverlayActive(false)
      setOverlayCursor(null)
      // 回报 main 结束控制会话窗口：键盘封锁（main 侧 isKeyboardBlocked 判定）
      // 随遮罩同步解除，否则接管后用户鼠标自由但键盘仍被吞，接管不完整。
      const wcId = browserUseWcIdRef.current
      if (wcId !== null) {
        void window.api.browserUseOverlayReleased({ wcId }).catch(() => undefined)
      }
    }, [])

    // 控制期键盘封锁下的接管通道：webview 聚焦时用户按键到不了宿主，
    // main 侧拦截 Escape 并经 browseruse:overlay-release 转发，效果等同遮罩上的 Esc 键
    useEffect(() => {
      const unsubscribe = window.api.onBrowserUseOverlayRelease(({ wcId }) => {
        if (browserUseWcIdRef.current === null || wcId !== browserUseWcIdRef.current) return
        handleOverlayRelease()
      })
      return unsubscribe
    }, [handleOverlayRelease])

    // ── HTML5 全屏（P1-3）──
    // webview 内网页请求全屏（典型为视频全屏按钮）时，Chromium 只在 guest 视口内铺满，
    // 宿主仍被面板布局裁剪。这里监听 enter/leave 事件给内容容器切 fixed inset-0
    // 最高层级样式，覆盖标签条/地址栏/工作台布局；Esc 或网页主动退出由 Chromium
    // 原生触发 leave 事件恢复。webview 不能经 portal 移动 DOM（会重载），只能改 CSS；
    // 祖先节点常驻 transform/backdrop-filter 的包含块禁令见 FreePaneHost 头注释。
    const [htmlFullscreen, setHtmlFullscreen] = useState(false)
    useEffect(() => {
      const webview = webviewRef.current
      if (!webview) return
      const onEnter = (): void => setHtmlFullscreen(true)
      const onLeave = (): void => setHtmlFullscreen(false)
      webview.addEventListener('enter-html-full-screen', onEnter)
      webview.addEventListener('leave-html-full-screen', onLeave)
      return () => {
        webview.removeEventListener('enter-html-full-screen', onEnter)
        webview.removeEventListener('leave-html-full-screen', onLeave)
      }
    }, [])

    // body 全屏态标记：全局 CSS 的语义锚点（查找框/悬停预览/遮罩由 React state 直接隐藏）。
    // 全屏中 webview 销毁/标签关闭时不保证派发 leave，卸载兜底必须回收标记。
    useEffect(() => {
      if (!htmlFullscreen) return
      document.body.classList.add('web-html-fullscreen')
      return () => {
        document.body.classList.remove('web-html-fullscreen')
      }
    }, [htmlFullscreen])

    // 浏览器历史采集：只记录确认的用户导航；恢复、休眠和 Agent 操作均不落历史。
    useEffect(() => {
      const webview = webviewRef.current
      if (!webview) return
      let disposed = false

      const readPage = (): { url: string; title: string } => {
        try {
          return {
            url: webview.getURL() || '',
            title: webview.getTitle() || ''
          }
        } catch {
          return { url: '', title: '' }
        }
      }
      const isHttpUrl = (url: string): boolean => /^https?:\/\//i.test(url)
      const clearTimer = (): void => {
        if (historyTimerRef.current !== null) {
          window.clearTimeout(historyTimerRef.current)
          historyTimerRef.current = null
        }
      }
      const faviconHintForPage = (url: string): string | undefined => {
        const hint = historyFaviconHintRef.current
        if (!hint) return undefined
        try {
          return new URL(url).origin === hint.origin ? hint.source : undefined
        } catch {
          return undefined
        }
      }
      const scheduleRecord = (epoch: number, snapshotUrl: string): void => {
        if (disposed || agentHistorySuppressedRef.current) return
        if (!isHttpUrl(snapshotUrl)) return
        clearTimer()
        historyTimerRef.current = window.setTimeout(() => {
          historyTimerRef.current = null
          const pending = historyPendingRef.current
          if (
            disposed ||
            agentHistorySuppressedRef.current ||
            historyEpochRef.current !== epoch ||
            !pending ||
            pending.epoch !== epoch ||
            pending.url !== snapshotUrl
          ) {
            return
          }
          const page = readPage()
          if (!isHttpUrl(page.url)) return
          historyPendingRef.current = null
          historyRecordedEpochRef.current = epoch
          historyRecordedUrlRef.current = snapshotUrl
          historyRecordedPageUrlRef.current = page.url
          void window.api.browserHistory
            .record({
              url: snapshotUrl,
              title: page.title,
              favicon: faviconHintForPage(page.url)
            })
            .catch(() => undefined)
        }, 900)
      }
      const syncTitleMeta = (): void => {
        if (agentHistorySuppressedRef.current) return
        const page = readPage()
        if (
          !isHttpUrl(page.url) ||
          historyRecordedEpochRef.current !== historyEpochRef.current ||
          historyRecordedPageUrlRef.current !== page.url
        ) {
          return
        }
        void window.api.browserHistory
          .updateMeta({ url: historyRecordedUrlRef.current, title: page.title })
          .catch(() => undefined)
      }
      const syncFaviconMeta = (favicon: string): void => {
        const page = readPage()
        if (!isHttpUrl(page.url)) return
        try {
          historyFaviconHintRef.current = {
            origin: new URL(page.url).origin,
            source: favicon
          }
        } catch {
          return
        }
        if (
          agentHistorySuppressedRef.current ||
          historyRecordedEpochRef.current !== historyEpochRef.current ||
          historyRecordedPageUrlRef.current !== page.url
        ) {
          return
        }
        void window.api.browserHistory
          .updateMeta({
            url: historyRecordedUrlRef.current,
            title: page.title,
            favicon
          })
          .catch(() => undefined)
      }
      historyFaviconMetaRef.current = syncFaviconMeta

      const installGestureScript = (): void => {
        try {
          const currentUrl = webview.getURL() || ''
          if (!currentUrl.startsWith('http') || isGoogleAuthUrl(currentUrl)) return
        } catch {
          return
        }
        try {
          void webview
            .executeJavaScript(BROWSER_HISTORY_GESTURE_INSTALL_SCRIPT, true)
            .catch(() => undefined)
        } catch {
          // webview 尚未附着时忽略。
        }
      }

      const onWillNavigate = (event: Event): void => {
        const targetUrl = (event as Event & { url?: string }).url ?? ''
        if (!isHttpUrl(targetUrl)) return
        if (overlayWasActiveRef.current && !overlayReleasedRef.current) return
        markBrowserNavigation(paneId, tab.id, 'user')
      }

      const onDidStartNavigation = (event: Event): void => {
        const details = event as Event & { isMainFrame?: boolean; isInPlace?: boolean }
        if (details.isMainFrame === false || details.isInPlace) return
        clearTimer()
        historyEpochRef.current += 1
        historyPendingRef.current = null
      }

      const onDidNavigate = (): void => {
        clearTimer()
        historyEpochRef.current += 1
        historyPendingRef.current = null
        const epoch = historyEpochRef.current
        const page = readPage()
        if (!isHttpUrl(page.url)) return
        const intent = consumeBrowserNavigation(paneId, tab.id)
        if (intent === 'agent') {
          agentHistorySuppressedRef.current = true
          return
        }
        if (intent === 'user') {
          agentHistorySuppressedRef.current = false
          historyPendingRef.current = { epoch, url: page.url }
          scheduleRecord(epoch, page.url)
        }
      }

      const onDidNavigateInPage = (): void => {
        const epochAtQuery = historyEpochRef.current
        const urlAtQuery = readPage().url
        if (isGoogleAuthUrl(urlAtQuery)) {
          consumeBrowserNavigation(paneId, tab.id)
          return
        }
        if (!isHttpUrl(urlAtQuery)) return
        const intent = consumeBrowserNavigation(paneId, tab.id)
        if (intent === 'agent') {
          clearTimer()
          historyEpochRef.current += 1
          historyPendingRef.current = null
          agentHistorySuppressedRef.current = true
          return
        }
        if (intent === 'user') {
          clearTimer()
          historyEpochRef.current += 1
          const epoch = historyEpochRef.current
          agentHistorySuppressedRef.current = false
          historyPendingRef.current = { epoch, url: urlAtQuery }
          scheduleRecord(epoch, urlAtQuery)
          return
        }
        if (overlayWasActiveRef.current && !overlayReleasedRef.current) return
        try {
          void webview
            .executeJavaScript(BROWSER_HISTORY_GESTURE_QUERY_SCRIPT)
            .then((result: unknown) => {
              if (disposed || historyEpochRef.current !== epochAtQuery) return
              if (readPage().url !== urlAtQuery) return
              const gesture = result as { gestureAt?: unknown; now?: unknown } | null
              const gestureAt = typeof gesture?.gestureAt === 'number' ? gesture.gestureAt : 0
              const pageNow = typeof gesture?.now === 'number' ? gesture.now : 0
              if (gestureAt <= 0 || pageNow < gestureAt || pageNow - gestureAt > 2000) return
              clearTimer()
              historyEpochRef.current += 1
              const epoch = historyEpochRef.current
              agentHistorySuppressedRef.current = false
              historyPendingRef.current = { epoch, url: urlAtQuery }
              scheduleRecord(epoch, urlAtQuery)
            })
            .catch(() => undefined)
        } catch {
          // webview 未附着时忽略。
        }
      }

      const onDidStopLoading = (): void => {
        const pending = historyPendingRef.current
        if (
          !agentHistorySuppressedRef.current &&
          pending &&
          pending.epoch === historyEpochRef.current
        ) {
          scheduleRecord(pending.epoch, pending.url)
        }
      }
      const onDidFailLoad = (event: Event): void => {
        const details = event as Event & { errorCode?: number; isMainFrame?: boolean }
        if (details.isMainFrame === false) return
        clearTimer()
        if (details.errorCode !== -3) historyPendingRef.current = null
      }

      webview.addEventListener('dom-ready', installGestureScript)
      webview.addEventListener('will-navigate', onWillNavigate)
      webview.addEventListener('did-start-navigation', onDidStartNavigation)
      webview.addEventListener('did-navigate', onDidNavigate)
      webview.addEventListener('did-navigate-in-page', onDidNavigateInPage)
      webview.addEventListener('did-stop-loading', onDidStopLoading)
      webview.addEventListener('did-fail-load', onDidFailLoad)
      webview.addEventListener('page-title-updated', syncTitleMeta)
      installGestureScript()

      return () => {
        disposed = true
        clearTimer()
        if (historyFaviconMetaRef.current === syncFaviconMeta) {
          historyFaviconMetaRef.current = null
        }
        webview.removeEventListener('dom-ready', installGestureScript)
        webview.removeEventListener('will-navigate', onWillNavigate)
        webview.removeEventListener('did-start-navigation', onDidStartNavigation)
        webview.removeEventListener('did-navigate', onDidNavigate)
        webview.removeEventListener('did-navigate-in-page', onDidNavigateInPage)
        webview.removeEventListener('did-stop-loading', onDidStopLoading)
        webview.removeEventListener('did-fail-load', onDidFailLoad)
        webview.removeEventListener('page-title-updated', syncTitleMeta)
      }
    }, [paneId, tab.id, binding])

    return (
      <div
        className={htmlFullscreen ? 'fixed inset-0 z-modal bg-black' : 'absolute inset-0'}
        style={{ display: visible || htmlFullscreen ? undefined : 'none' }}
      >
        {visible && !htmlFullscreen && (
          <WebviewFindBar
            webviewRef={webviewRef}
            disabled={isHibernated || Boolean(loadError)}
            expose={handleFindBarExpose}
          />
        )}
        {isLoading && !loadError && !isHibernated && !hasShownContent && !htmlFullscreen && (
          // 首屏白屏期保留全量居中转圈；已有内容后的加载反馈由标签条转圈与
          // 地址栏停止按钮表达（P0-6），不再叠加悬浮胶囊。
          <div className="absolute inset-0 flex items-center justify-center bg-white/70 z-10">
            <div className="flex flex-col items-center gap-2">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              <span className="text-caption text-text-secondary">
                {elapsedSeconds >= 15 ? '页面加载较慢…' : `已等待 ${elapsedSeconds}s`}
              </span>
            </div>
          </div>
        )}

        {/* 悬停链接预览：左下角贴边单行胶囊，不响应鼠标事件 */}
        {showHoverPreview && !htmlFullscreen && (
          <div className="absolute bottom-0 left-0 z-10 pointer-events-none max-w-[60%]">
            <div
              className="truncate rounded-tr-md border border-b-0 border-l-0 border-black/[0.08] bg-white/95 px-2 py-[3px] text-caption text-text-secondary shadow-sm"
              style={{ maxWidth: 'min(520px, 100%)' }}
            >
              {hoverTargetUrl}
            </div>
          </div>
        )}

        {loadError && !htmlFullscreen && (
          <div className="absolute inset-0 flex items-center justify-center bg-white/90 z-10">
            <div className="flex flex-col items-center gap-2.5 p-5 max-w-xs">
              <AppIcon name={loadError.icon} size={32} className="text-red-500" />
              <p className="text-body text-text-primary text-center font-medium">
                {loadError.title}
              </p>
              <p className="text-caption text-text-secondary text-center">{loadError.subtitle}</p>
              <button
                type="button"
                onClick={handleRetry}
                className="mt-1 h-9 px-4 rounded-lg bg-primary text-body font-medium text-white hover:opacity-90 transition-opacity"
              >
                重试
              </button>
            </div>
          </div>
        )}

        {isHibernated && !loadError && !htmlFullscreen && (
          <div className="absolute inset-0 flex items-center justify-center bg-white/85 z-10">
            <div className="flex flex-col items-center gap-2">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              <span className="text-caption text-text-secondary">正在唤醒…</span>
            </div>
          </div>
        )}

        <webview
          ref={webviewRef}
          id={`free-web-${tab.id}`}
          src="about:blank"
          partition="persist:shared"
          className={`w-full h-full bg-white ${isHibernated ? 'invisible pointer-events-none' : ''}`}
          // React 18 会丢弃自定义元素上的布尔属性 allowpopups={true}，必须传字符串确保挂出真实 DOM 属性，
          // 否则跨域 iframe（如 Gemini 账号菜单 ogs.google.com）内的 target="_blank" 无法触发 setWindowOpenHandler。
          allowpopups={'true' as unknown as boolean}
          // plugins 启用 Chromium PDF Viewer，PDF 链接在面板内直接渲染而非落下载；
          // 仅浏览器型面板开启——AI 平台面板无 PDF 浏览诉求，保持最小权限面
          plugins
          tabIndex={-1}
        />
        {/* Agent 控制遮罩：DOM 顺序在 webview 之后叠 z-20，仅 active 时渲染（见组件头说明）。
            Esc 可达性说明（W4 未决问题 2）：webview 聚焦时按键由 guest 进程消费，
            宿主的 capture 监听收不到 Esc。遮罩激活瞬间会把焦点收进宿主根节点（组件内部
            实现），此后 Esc 正常生效；若焦点竞态导致 Esc 偶发不可达，右上角「接管」
            按钮在全量拦截链上始终可点，作为兜底出口——按任务约定接受此现状。 */}
        {!htmlFullscreen && <ExternalAuthOverlay webviewRef={webviewRef} />}
        {!htmlFullscreen && (
          <AgentControlOverlay
            active={overlayActive}
            cursor={overlayCursor}
            onRelease={handleOverlayRelease}
          />
        )}
      </div>
    )
  }
)

FreeWebTabView.displayName = 'FreeWebTabView'

export default FreeWebTabView
