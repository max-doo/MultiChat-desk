// 共享浏览器地址栏（自由面板 / 侧边槽位 / 编辑区三宿主共用）
//
// 抽取自 FreeWebPaneContent 与 KbBrowserSurface 的双份实现：
// 后退/前进/刷新（加载期切换为停止）、URL 输入、复制链接、缩放指示与弹层、
// 书签控制、剪藏入口、系统浏览器打开。宿主差异收敛为 props：
// - clipAdapter：剪藏动作适配器（free / workbench 两种语义）；
// - showMaximizeInZoomPopover：仅自由面板在缩放弹层内提供 Zen 最大化按钮。
//
// P0-6：当前标签加载期间刷新按钮变为停止按钮（点击 stop），加载结束恢复刷新。
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FreeWebTab } from '../../../../../shared/types/freeWorkbench'
import { AppIcon } from '../../icons/AppIcon'
import WebClipActions from '../../webclip/WebClipActions'
import type { WebClipAdapter } from '../../webclip/useWebClipController'
import { BrowserBookmarkControl } from './bookmarks/BrowserBookmarkControl'
import { displayUrl, normalizeWebInput } from './webTabUtils'
import OmniboxDropdown from './OmniboxDropdown'
import { useOmniboxController } from './useOmniboxController'
import BrowserSiteInfoButton from './BrowserSiteInfoPopover'
import BrowserDownloadsButton from './BrowserDownloadsButton'
import { zoomFactorToPercent } from '../../../../../shared/utils/webZoom'
import { markBrowserNavigation } from '../../../services/browserHistoryBridge'
import type { FreeWebTabNavState, WebTabViewHandle } from './WebTabView'
import type { WebTabStoreBinding } from './webTabStoreContext'
import type { BrowserZoomControls } from './useBrowserZoom'
import {
  registerBrowserAddressBar,
  unregisterBrowserAddressBar
} from './browserAddressBarRegistry'

export interface BrowserAddressBarProps {
  paneId: string
  binding: WebTabStoreBinding
  activeTab: FreeWebTab | undefined
  activeNav: FreeWebTabNavState
  getTabHandle: (tabId: string) => WebTabViewHandle | undefined
  clipAdapter: WebClipAdapter
  zoom: BrowserZoomControls
  /** 仅自由面板：缩放弹层内提供 Zen 最大化切换按钮 */
  showMaximizeInZoomPopover?: boolean
  /** 搜索引擎偏好（用户级全局偏好，由宿主注入） */
  searchEngine?: string
  /** Zen 最大化当前是否作用于本 pane（宿主注入；仅自由面板传） */
  maximized?: boolean
  /** Zen 最大化切换（宿主注入；仅自由面板传） */
  onToggleMaximize?: () => void
  /** 下载气泡归属判定：只有发起下载的浏览器界面自动展开气泡（P1-2） */
  ownsWcId: (wcId: number) => boolean
  /** 宿主当前是否在屏可见：隐藏保活状态下抑制自动弹出并收起浮层 */
  surfaceVisible?: boolean
}

function BrowserAddressBarInner({
  paneId,
  binding,
  activeTab,
  activeNav,
  getTabHandle,
  clipAdapter,
  zoom,
  showMaximizeInZoomPopover,
  searchEngine,
  maximized = false,
  onToggleMaximize,
  ownsWcId,
  surfaceVisible = true
}: BrowserAddressBarProps): JSX.Element {
  const { applyZoomStep } = zoom
  const pillRef = useRef<HTMLDivElement | null>(null)

  const navigateActiveTab = useCallback(
    (raw: string): void => {
      if (!activeTab) return
      const target = normalizeWebInput(raw, searchEngine)
      if (!target) return
      const handle = getTabHandle(activeTab.id)
      // 同 URL 输入等同 Chrome 的重新加载；休眠标签则按新导航落 store（reactiveUrl 管道接管）
      if (target === activeTab.url && handle && !activeTab.isHibernated) {
        handle.reload()
        return
      }
      binding.actions.webNavigateTab(activeTab.id, target, 'user')
    },
    [activeTab, getTabHandle, binding, searchEngine]
  )

  // Alt+Enter / 中键新开：normalize 后按前后台语义落 webAddTab（P0-2 联想交互表）
  const openInputInNewTab = useCallback(
    (raw: string, background: boolean): void => {
      const target = normalizeWebInput(raw, searchEngine)
      if (!target) return
      binding.actions.webAddTab(target, 'user', {
        activate: !background,
        openerTabId: activeTab?.id
      })
    },
    [activeTab?.id, binding, searchEngine]
  )

  const openBrowserUrl = useCallback(
    (url: string, disposition: 'current' | 'new-tab'): void => {
      if (!activeTab || disposition === 'new-tab') {
        binding.actions.webAddTab(url, 'user')
        return
      }
      binding.actions.webNavigateTab(activeTab.id, url, 'user')
    },
    [activeTab, binding]
  )

  // ── 地址栏输入 + 联想（Omnibox，P0-2）：交互状态机全在 useOmniboxController ──
  const omnibox = useOmniboxController({
    binding,
    navigateCurrent: navigateActiveTab,
    openNewTab: openInputInNewTab,
    baselineText: () => {
      const paneNow = binding.reader.getPane()
      const tabNow = paneNow?.tabs.find((t) => t.id === paneNow.activeTabId) ?? paneNow?.tabs[0]
      return tabNow ? displayUrl(tabNow.url) : ''
    }
  })

  // 切换标签/导航落定后（未聚焦时）输入框跟随新地址
  useEffect(() => {
    omnibox.syncBaseline()
  }, [activeTab?.id, activeTab?.url])

  // 注册表导出：focus-address（Ctrl+L/Alt+D/F6）与 bookmark（Ctrl+D）命令入口
  useEffect(() => {
    const controls = {
      focusInput: () => {
        omnibox.focusAndSelect()
      },
      triggerBookmark: () => {
        bookmarkApiRef.current?.triggerStar()
      }
    }
    registerBrowserAddressBar(paneId, controls)
    return () => unregisterBrowserAddressBar(paneId, controls)
  }, [paneId])
  const bookmarkApiRef = useRef<{ triggerStar: () => void } | null>(null)

  // 复制链接按钮的短暂勾选反馈（视觉语义足够，不上 toast 文案）
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<number | null>(null)
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    }
  }, [])

  const activeHandle = activeTab ? getTabHandle(activeTab.id) : undefined
  const canUseNavButtons = Boolean(activeTab?.url) && !activeTab?.isHibernated

  // ── 放大镜弹层（Chrome 对齐）：仅当缩放 ≠ 100% 时出现在地址栏右端；
  // 点击外部/Esc 消失，弹层内 +/- 点击不消失。
  const activeZoomFactor = activeTab?.zoomFactor ?? 1
  const [zoomPopoverOpen, setZoomPopoverOpen] = useState(false)
  const zoomBtnRef = useRef<HTMLButtonElement | null>(null)
  const zoomPopoverRef = useRef<HTMLDivElement | null>(null)
  const zoomAnchorRect = zoomPopoverOpen ? zoomBtnRef.current?.getBoundingClientRect() ?? null : null
  useEffect(() => {
    if (!zoomPopoverOpen) return
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node
      if (
        !zoomPopoverRef.current?.contains(target) &&
        !zoomBtnRef.current?.contains(target)
      ) {
        setZoomPopoverOpen(false)
      }
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setZoomPopoverOpen(false)
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [zoomPopoverOpen])
  // 缩放回到 100% 时弹层失去存在意义（放大镜入口消失），同步收起
  useEffect(() => {
    if (activeZoomFactor === 1 && zoomPopoverOpen) setZoomPopoverOpen(false)
  }, [activeZoomFactor, zoomPopoverOpen])

  const zoomPopoverWidth = showMaximizeInZoomPopover ? 216 : 150
  const maximizedHere = showMaximizeInZoomPopover ? maximized : false

  const navButtonClass = useCallback(
    (enabled: boolean): string =>
      `w-7 h-7 rounded-md flex items-center justify-center ${
        enabled
          ? 'text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10'
          : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'
      }`,
    []
  )

  const zoomPercentLabel = useMemo(() => zoomFactorToPercent(activeZoomFactor), [activeZoomFactor])

  return (
    <>
      <div className="h-9 px-2.5 bg-white dark:bg-gray-900 border-b border-black/[0.06] dark:border-white/5 flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            if (!activeTab) return
            markBrowserNavigation(paneId, activeTab.id, 'user')
            activeHandle?.goBack()
          }}
          disabled={!canUseNavButtons || !activeNav.canGoBack}
          title="后退"
          className={navButtonClass(canUseNavButtons && activeNav.canGoBack)}
        >
          <AppIcon name="chevron_left" size={18} />
        </button>
        <button
          type="button"
          onClick={() => {
            if (!activeTab) return
            markBrowserNavigation(paneId, activeTab.id, 'user')
            activeHandle?.goForward()
          }}
          disabled={!canUseNavButtons || !activeNav.canGoForward}
          title="前进"
          className={navButtonClass(canUseNavButtons && activeNav.canGoForward)}
        >
          <AppIcon name="chevron_right" size={18} />
        </button>
        {activeNav.isLoading && canUseNavButtons ? (
          // P0-6：加载期间刷新按钮变为停止按钮
          <button
            type="button"
            onClick={() => activeHandle?.stop()}
            title="停止加载"
            className={navButtonClass(true)}
          >
            <AppIcon name="close" size={18} />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => activeHandle?.reload()}
            disabled={!canUseNavButtons}
            title="刷新"
            className={navButtonClass(canUseNavButtons)}
          >
            <AppIcon name="refresh" size={18} />
          </button>
        )}

        <div ref={pillRef} className="group relative flex-1 min-w-0 h-8 rounded-full bg-slate-100 dark:bg-white/[0.06] border border-transparent focus-within:border-primary focus-within:bg-white dark:focus-within:bg-gray-800 flex items-center px-3 gap-1.5 transition-all">
          {/* 站点设置入口（P1-1）：当前站点存在已保存权限决定时出现在输入框左侧 */}
          <BrowserSiteInfoButton
            url={activeTab?.url}
            onReload={() => activeHandle?.reload()}
          />
          <input
            ref={omnibox.inputRef}
            type="text"
            placeholder="输入网址或搜索"
            spellCheck={false}
            {...omnibox.inputProps}
            className="flex-1 min-w-0 bg-transparent text-body font-mono text-gray-700 dark:text-gray-200 focus:outline-none"
          />
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              const url = activeTab?.url
              if (!url) return
              // 走主进程剪贴板：webview 交互后宿主 document 常处失焦态，
              // 此时 navigator.clipboard.writeText 必然拒绝（复制静默失败）。
              void window.api.writeClipboardText(url).then((result) => {
                if (!result?.success) return
                setCopied(true)
                if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
                copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1200)
              }).catch(() => undefined)
            }}
            disabled={!activeTab?.url}
            title={copied ? '已复制' : '复制链接'}
            className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 invisible group-focus-within:visible ${
              activeTab?.url
                ? copied
                  ? 'text-emerald-500'
                  : 'text-gray-500 hover:text-gray-700 hover:bg-black/5 dark:text-gray-400 dark:hover:text-gray-200 dark:hover:bg-white/10'
                : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'
            }`}
          >
            <AppIcon name={copied ? 'check' : 'content_copy'} size={15} />
          </button>
          {/* 缩放指示入口（Chrome 对齐）：仅当缩放 ≠ 100% 时出现，点击展开倍数调节弹层 */}
          {activeZoomFactor !== 1 && (
            <button
              ref={zoomBtnRef}
              type="button"
              onClick={() => setZoomPopoverOpen((v) => !v)}
              title="缩放选项"
              className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                zoomPopoverOpen
                  ? 'text-primary bg-primary-fill/10'
                  : 'text-gray-500 hover:text-gray-700 hover:bg-black/5 dark:text-gray-400 dark:hover:bg-white/10 dark:hover:text-gray-200'
              }`}
            >
              <AppIcon name="zoom_in" size={15} />
            </button>
          )}

          {/* 联想下拉（P0-2）：portal fixed 定位于输入容器正下方，宽度一致 */}
          {omnibox.dropdown && pillRef.current && (
            <OmniboxDropdown state={omnibox.dropdown} anchorRect={pillRef.current.getBoundingClientRect()} />
          )}
        </div>

        <BrowserBookmarkControl
          url={activeTab?.url}
          title={activeTab?.title}
          favicon={activeTab?.favicon}
          onNavigate={openBrowserUrl}
          expose={(api) => {
            bookmarkApiRef.current = api
          }}
        />

        <WebClipActions adapter={clipAdapter} url={activeTab?.url} isHibernated={activeTab?.isHibernated} />

        {/* 下载按钮（P1-2）：本次运行首个下载后出现，位于剪藏之后、系统浏览器之前 */}
        <BrowserDownloadsButton ownsWcId={ownsWcId} surfaceVisible={surfaceVisible} />

        <button
          type="button"
          onClick={() => {
            const url = activeTab?.url
            if (!url) return
            void window.api.openExternal(url).catch(() => undefined)
          }}
          disabled={!activeTab?.url}
          title="在系统浏览器中打开"
          className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${
            activeTab?.url
              ? 'text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10'
              : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'
          }`}
        >
          <AppIcon name="open_in_new" size={16} />
        </button>
      </div>

      {/* 缩放弹层：减号 / 百分比 / 加号（+ 自由面板的 Zen 最大化按钮）；
          点击弹层外部或 Esc 消失，弹层内点击不消失 */}
      {zoomPopoverOpen && zoomAnchorRect &&
        createPortal(
          <div
            ref={zoomPopoverRef}
            style={{
              top: zoomAnchorRect.bottom + 6,
              left: Math.max(8, Math.min(window.innerWidth - zoomPopoverWidth - 8, zoomAnchorRect.right - zoomPopoverWidth)),
              width: zoomPopoverWidth
            }}
            className="fixed z-popover liquid-glass-menu rounded-xl py-1.5 select-none context-menu-animate context-menu-origin-top-right"
          >
            <div className="flex items-center gap-1 px-2">
              <button
                type="button"
                onClick={() => applyZoomStep('out')}
                title="缩小"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                <AppIcon name="remove" size={17} />
              </button>
              <span className="flex-1 text-center text-label font-medium text-gray-700 dark:text-gray-200 tabular-nums">
                {zoomPercentLabel}%
              </span>
              <button
                type="button"
                onClick={() => applyZoomStep('in')}
                title="放大"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
              >
                <AppIcon name="add" size={17} />
              </button>
              {showMaximizeInZoomPopover && (
                <>
                  <div className="w-px h-5 bg-black/10 dark:bg-white/10 mx-1 shrink-0" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => {
                      setZoomPopoverOpen(false)
                      onToggleMaximize?.()
                    }}
                    title="全屏显示"
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                  >
                    <AppIcon name={maximizedHere ? 'compress' : 'center_focus_strong'} size={16} />
                  </button>
                </>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

const BrowserAddressBar = memo(BrowserAddressBarInner)
export default BrowserAddressBar
