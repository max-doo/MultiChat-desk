// 副侧边栏垂直 dock（主/副双栏 redesign）：36px 窄条——
// 面板图标流（点击激活/展开）+ [+]（紧跟图标流，不沉底）+ [开合 chevron 沉底]。
//
// 交互契约（原型确认版）：
// - 图标即面板身份：AI 显示平台官方 logo，其余类型直显彩色图标（不套底色方块）；
// - 活动点：终端有存活子进程（稳定绿点）、Agent 生成中（呼吸绿点）；
// - 右键图标 = 上下文菜单「移至主侧边栏 / 关闭面板」——交换/移出刻意不进面板界面，
//   保持面板内容零 chrome；
// - 折叠态（副栏收起）dock 独立存活：点击图标 = 展开并激活；chevron 切换开合。
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import CustomDropdown from '../CustomDropdown'
import { AppIcon } from '../icons/AppIcon'
import { useWorkbenchStore, type KbPanelInstance } from '../../store/workbenchStore'
import { useAppStore } from '../../store/appStore'
import { KB_PANEL_KIND_META } from './kbPanelMeta'
import { kbPanelLabel } from './kbPanelKeys'
import { renderKbNewPanelMenu } from './KbNewPanelMenu'
import { requestDisposePanel } from './kbPanelCloseFlow'
import { useKbPanelActivityStore } from './kbPanelActivity'

interface DockMenuState {
  panelId: string
  x: number
  y: number
}

function DockIcon({ panel, active }: { panel: KbPanelInstance; active: boolean }): JSX.Element {
  const models = useAppStore((s) => s.models)
  const busy = useKbPanelActivityStore((s) => s.active[panel.id] === true)
  const activateSecondaryPanel = useWorkbenchStore((s) => s.activateSecondaryPanel)
  const platformModel = panel.kind === 'ai' ? models.find((m) => m.id === panel.platform) : undefined
  const meta = KB_PANEL_KIND_META[panel.kind]
  const label = kbPanelLabel(panel, { platformName: platformModel?.name })

  return (
    <button
      type="button"
      data-dock-icon={panel.id}
      onClick={() => activateSecondaryPanel(panel.id, { ensureSidebarVisible: true })}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
        // 右键菜单由 dock 容器统一挂（读取 dataset 定位）
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
        window.dispatchEvent(
          new CustomEvent('kb-dock-contextmenu', {
            detail: { panelId: panel.id, x: rect.left, y: e.clientY }
          })
        )
      }}
      title={`${label}${active ? '（显示中）' : '（点击切换 · 右键更多操作）'}`}
      className={`dock-icon relative w-7 h-7 rounded-[8px] flex items-center justify-center transition-colors ${
        active ? 'bg-white dark:bg-gray-700 shadow-[0_1px_4px_rgba(15,23,42,0.14)]' : 'hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
      }`}
    >
      {active && (
        <span className="absolute left-[-4px] top-1/2 -translate-y-1/2 w-[2.5px] h-[14px] rounded-full bg-blue-500" />
      )}
      {// 图标直显不套底色方块：嵌套徽章在 36px 窄条里有效像素太小（11/36），
      // 彩色图标本体直接承载身份（AI 用平台官方 logo）
      panel.kind === 'ai' ? (
        platformModel?.logo ? (
          <img src={platformModel.logo} alt="" className="w-[20px] h-[20px]" draggable={false} />
        ) : (
          <AppIcon name="auto_awesome" size={19} className="text-blue-600 dark:text-blue-300" />
        )
      ) : (
        <AppIcon name={meta.icon} size={19} className={meta.iconColorClass} />
      )}
      {busy && (
        <span
          className={`absolute bottom-0 right-0 w-[7px] h-[7px] rounded-full bg-emerald-500 border border-white dark:border-gray-900 ${
            panel.kind === 'agent' ? 'animate-pulse' : ''
          }`}
        />
      )}
    </button>
  )
}

function KbSecondaryDockInner(): JSX.Element | null {
  const panels = useWorkbenchStore((s) => s.kbPanels)
  const kbSecondary = useWorkbenchStore((s) => s.kbSecondary)
  const toggleSecondaryOpen = useWorkbenchStore((s) => s.toggleSecondaryOpen)
  const movePanelToPrimary = useWorkbenchStore((s) => s.movePanelToPrimary)
  const kbPrimary = useWorkbenchStore((s) => s.kbPrimary)
  const [menu, setMenu] = useState<DockMenuState | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  // 图标右键菜单：经 window 事件上抛（按钮在 memo 组件内，事件穿透到容器统一处理）
  useEffect(() => {
    const handler = (e: Event): void => {
      const detail = (e as CustomEvent<{ panelId: string; x: number; y: number }>).detail
      if (!detail?.panelId) return
      setMenu({ panelId: detail.panelId, x: detail.x, y: detail.y })
    }
    window.addEventListener('kb-dock-contextmenu', handler)
    return () => window.removeEventListener('kb-dock-contextmenu', handler)
  }, [])

  useEffect(() => {
    if (!menu) return
    const onPointerDown = (e: MouseEvent | PointerEvent): void => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(null)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenu(null)
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const orderedPanels = kbSecondary.order
    .map((id) => panels[id])
    .filter((p): p is KbPanelInstance => Boolean(p))

  const menuPanel = menu ? panels[menu.panelId] : undefined
  const primaryPanel = kbPrimary.current ? panels[kbPrimary.current] : undefined

  const handleMoveToPrimary = useCallback((): void => {
    if (!menu) return
    movePanelToPrimary(menu.panelId)
    setMenu(null)
  }, [menu, movePanelToPrimary])

  const handleClose = useCallback((): void => {
    if (!menu) return
    const panelId = menu.panelId
    setMenu(null)
    void requestDisposePanel(panelId)
  }, [menu])

  if (orderedPanels.length === 0) return null

  return (
    <div
      className="absolute right-0 top-0 bottom-0 w-[36px] flex flex-col items-center pt-1.5 pb-1.5 bg-white dark:bg-gray-900 border-l border-black/[0.05] dark:border-white/5 z-10 select-none"
      data-kb-dock
    >
      <div className="flex flex-col items-center gap-1 w-full overflow-y-auto" style={{ scrollbarWidth: 'none' }}>
        {orderedPanels.map((panel) => (
          <DockIcon key={panel.id} panel={panel} active={kbSecondary.activeId === panel.id} />
        ))}
      </div>
      <CustomDropdown
        value={null}
        onChange={() => undefined}
        className="relative shrink-0"
        dropdownWidth="w-52"
        direction="up"
        hideArrow
        buttonClassName="w-7 h-7 mt-1 rounded-[8px] flex items-center justify-center text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors"
        renderButton={() => <AppIcon name="add" size={15} />}
        renderContent={(close) => renderKbNewPanelMenu(close)}
      />
      <button
        type="button"
        onClick={() => toggleSecondaryOpen()}
        title={kbSecondary.open ? '收起副侧边栏（面板保活）' : '展开副侧边栏'}
        className="w-7 h-7 mt-auto shrink-0 rounded-[8px] flex items-center justify-center text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-black/[0.06] dark:hover:bg-white/[0.08] transition-colors"
      >
        <AppIcon name={kbSecondary.open ? 'chevron_right' : 'chevron_left'} size={16} />
      </button>

      {menu && menuPanel &&
        createPortal(
          <>
            {/* 全屏透明捕获层：覆盖 webview 的 guest 区域，点击任意处关闭菜单 */}
            <div
              className="fixed inset-0 z-dropdown bg-transparent no-drag"
              onPointerDown={() => setMenu(null)}
              onContextMenu={(e) => {
                e.preventDefault()
                setMenu(null)
              }}
            />
            <div
              ref={menuRef}
              className="fixed z-popover w-52 liquid-glass-menu rounded-xl p-1 select-none context-menu-animate"
              style={{
                left: Math.max(8, menu.x - 208),
                top: Math.min(menu.y, window.innerHeight - 130)
              }}
            >
              <button
                type="button"
                onClick={handleMoveToPrimary}
                className="w-full flex items-center gap-2.5 px-2.5 py-[7px] rounded-lg text-left hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
              >
                <span className="w-5 h-5 rounded-[5px] flex items-center justify-center shrink-0 bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300">
                  <AppIcon name="swap_horiz" size={12} />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-label font-medium text-gray-800 dark:text-gray-100 leading-tight">移至主侧边栏</span>
                  <span className="block text-caption text-gray-400 leading-tight mt-0.5">
                    {primaryPanel ? `与「${kbPanelLabel(primaryPanel)}」交换` : '主栏当前为空，直接移入'}
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={handleClose}
                className="w-full flex items-center gap-2.5 px-2.5 py-[7px] rounded-lg text-left hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors group"
              >
                <span className="w-5 h-5 rounded-[5px] flex items-center justify-center shrink-0 bg-red-50 text-rose-500 dark:bg-red-500/15">
                  <AppIcon name="close" size={12} />
                </span>
                <span className="flex-1 min-w-0">
                  <span className="block text-label font-medium text-gray-800 dark:text-gray-100 leading-tight group-hover:text-rose-600">关闭面板</span>
                  <span className="block text-caption text-gray-400 leading-tight mt-0.5">销毁该实例</span>
                </span>
              </button>
            </div>
          </>,
          document.body
        )}
    </div>
  )
}

const KbSecondaryDock = memo(KbSecondaryDockInner)
export default KbSecondaryDock
