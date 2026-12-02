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
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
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

export interface FreeWebTabNavState {
  canGoBack: boolean
  canGoForward: boolean
  isLoading: boolean
}

export interface FreeWebTabViewHandle {
  reload: () => void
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
  /** webContentsId 就绪上报：面板层据此登记 browser 类型并建立链接路由映射 */
  onWebviewReady?: (tabId: string, webContentsId: number) => void
}

const FreeWebTabView = forwardRef<FreeWebTabViewHandle, FreeWebTabViewProps>(
  ({ paneId, tab, visible, onNavStateChange, onFaviconChange, onWebviewReady }, ref) => {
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
        }
        registry.clear()
      }
    }, [])


    // ── browser-use 目标注册表（契约第三节）──
    // 与 registerWebviewType 共生的第二套登记：registerWebviewType 决定外链路由语义，
    // browseruse 注册表决定 Agent 可感知/操作的目标清单，两套独立互不干扰。
    // 登记时机与去重：dom-ready 链上 wcId 不变时只登记一次；渲染进程崩溃重建后
    // wcId 变化，此时换绑登记（旧 wcId 随之失效，注销由 main 侧/卸载兜底）。
    const browserUseWcIdRef = useRef<number | null>(null)
    useEffect(() => {
      return () => {
        // webview 元素销毁（含 LRU 真卸载、标签关闭、面板关闭）即注销注册表目标；
        // 休眠导航 about:blank 不注销——guest webContents 仍存活，目标保持有效。
        const wcId = browserUseWcIdRef.current
        if (wcId !== null) {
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
        // browser-use 登记：wcId 不变则幂等跳过（dom-ready 每次导航都触发 report）；
        // wcId 变化（崩溃重建）则先注销旧绑定再登记新目标。
        const prevWcId = browserUseWcIdRef.current
        if (prevWcId !== wcId) {
          if (prevWcId !== null) {
            unregisterBrowserUsePane(paneId, prevWcId)
          }
          browserUseWcIdRef.current = wcId
          // 契约最小实现：注册时携带当前 url（后续导航 main 侧可从 webContents 实时读取）。
          // url 取 store 最新值而非闭包 tab.url——回流可能领先于渲染提交。
          const state = useFreeWorkbenchStore.getState()
          const pane = state.panes[paneId]
          const liveTab = pane?.type === 'web' ? pane.tabs.find((t) => t.id === tab.id) : undefined
          registerBrowserUsePane(paneId, wcId, liveTab?.url || tab.url || '')
        }
        handleWebviewReady(wcId)
      }
    })

    useImperativeHandle(
      ref,
      () => ({
        reload: handleRefresh,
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

    // favicon 采集（尽力而为）：运行时状态，不入持久化契约
    useEffect(() => {
      const webview = webviewRef.current
      if (!webview) return
      const onFavicon = (event: Event): void => {
        const favicons = (event as { favicons?: string[] }).favicons
        if (Array.isArray(favicons) && favicons.length > 0) {
          onFaviconChange(tab.id, favicons[0])
        }
      }
      // page-favicon-updated 在部分站点/SPA 上不触发或仅给低分辨率图标，
      // dom-ready 后用 DOM 查询兜底（<link> 元素本身未跨域，.href 读取不受限）。
      const queryFaviconFromDom = (): void => {
        try {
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
              if (typeof href === 'string' && href) {
                onFaviconChange(tab.id, href)
              }
            })
            .catch(() => undefined)
        } catch {
          // webview 未附着时忽略
        }
      }
      webview.addEventListener('dom-ready', queryFaviconFromDom)
      webview.addEventListener('did-navigate-in-page', queryFaviconFromDom)
      webview.addEventListener('page-favicon-updated', onFavicon)
      // 跨站导航时先清掉旧 favicon（避免新站未出图标前沿用上一站的）；
      // 注意不要在 effect cleanup 中清理——LRU 卸载/重挂载不是语义上的导航，
      // cleanup 清空会导致休眠恢复或重挂载后永久退回字母徽章。
      const clearOnNavigate = (): void => onFaviconChange(tab.id, null)
      webview.addEventListener('did-navigate', clearOnNavigate)
      return () => {
        webview.removeEventListener('dom-ready', queryFaviconFromDom)
        webview.removeEventListener('did-navigate-in-page', queryFaviconFromDom)
        webview.removeEventListener('page-favicon-updated', onFavicon)
        webview.removeEventListener('did-navigate', clearOnNavigate)
      }
    }, [tab.id, onFaviconChange])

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
        overlayWasActiveRef.current = active
        setOverlayActive(active)
        if (!active) setOverlayCursor(null)
      })
      return unsubscribe
    }, [])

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

    return (
      <div
        className="absolute inset-0"
        style={{ display: visible ? undefined : 'none' }}
      >
        {visible && (
          <WebviewFindBar
            webviewRef={webviewRef}
            disabled={isHibernated || Boolean(loadError)}
            expose={handleFindBarExpose}
          />
        )}
        {isLoading && !loadError && !isHibernated && (
          hasShownContent ? (
            // 已有内容后的加载反馈降级为不拦截点击的悬浮指示：
            // 导航期间旧内容保持可见可交互（浏览器语义），不再全屏遮挡。
            <div className="absolute top-2 left-1/2 -translate-x-1/2 z-10 pointer-events-none flex items-center gap-1.5 px-2 py-1 rounded-full bg-white/90 border border-gray-200 shadow-sm">
              <div className="w-3 h-3 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              {elapsedSeconds >= 10 && (
                <span className="text-caption text-text-secondary">{elapsedSeconds}s</span>
              )}
            </div>
          ) : (
          <div className="absolute inset-0 flex items-center justify-center bg-white/70 z-10">
            <div className="flex flex-col items-center gap-2">
              <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              <span className="text-caption text-text-secondary">
                {elapsedSeconds >= 15 ? '页面加载较慢…' : `已等待 ${elapsedSeconds}s`}
              </span>
            </div>
          </div>
          )
        )}

        {loadError && (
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

        {isHibernated && !loadError && (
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
        <ExternalAuthOverlay webviewRef={webviewRef} />
        <AgentControlOverlay
          active={overlayActive}
          cursor={overlayCursor}
          onRelease={handleOverlayRelease}
        />
      </div>
    )
  }
)

FreeWebTabView.displayName = 'FreeWebTabView'

export default FreeWebTabView
