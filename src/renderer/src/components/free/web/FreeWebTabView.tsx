// 网页面板单标签 webview 实体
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
  useRef
} from 'react'
import type { FreeWebTab } from '../../../../../shared/types/freeWorkbench'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import {
  useWebviewLifecycle,
  type WebviewHibernationStore
} from '../../../hooks/useWebviewLifecycle'
import { AppIcon } from '../../icons/AppIcon'
import WebviewFindBar from '../../WebviewFindBar'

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

    // 休眠快照适配器：读写直落 store 的 FreeWebTab（7.2(1) 快照上提的唯一事实源）。
    // read/write 内一律 getState() 取最新，避免闭包缓存陈旧数据。
    const hibernation = useMemo<WebviewHibernationStore>(
      () => ({
        read: () => {
          const state = useFreeWorkbenchStore.getState()
          const pane = state.panes[paneId]
          if (!pane || pane.type !== 'web') return null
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
          useFreeWorkbenchStore
            .getState()
            .webSetTabHibernation(paneId, tab.id, true, {
              url: snapshot.url,
              scrollY: snapshot.scrollY
            })
        },
        clear: () => {
          useFreeWorkbenchStore.getState().webSetTabHibernation(paneId, tab.id, false, null)
        }
      }),
      [paneId, tab.id]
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
          useFreeWorkbenchStore.getState().webUpdateTabMeta(paneId, tab.id, {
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
    }, [paneId, tab.id])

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
          allowpopups
          // plugins 启用 Chromium PDF Viewer，PDF 链接在面板内直接渲染而非落下载；
          // 仅浏览器型面板开启——AI 平台面板无 PDF 浏览诉求，保持最小权限面
          plugins
          tabIndex={-1}
        />
      </div>
    )
  }
)

FreeWebTabView.displayName = 'FreeWebTabView'

export default FreeWebTabView
