// 自由工作台面板右键菜单（拖拽把手热区右键触发）
//
// 菜单契约（用户裁决 2026-11-30）：最大化/还原（与双击 header、Ctrl+Shift+M 同语义）、
// 更换类型（二级子菜单，确认后原位置换面板内容）、关闭（沿用既有确认链）。
// 视觉与交互对齐 FreeCompanionMenu / web 标签溢出菜单：liquid-glass-menu + portal 定位 +
// 外部点击 / Esc / 失焦关闭；子菜单为跟随式浮层，悬停或点击展开。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FreePaneState, FreePaneType } from '../../../../../shared/types/freeWorkbench'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import { AppIcon } from '../../icons/AppIcon'
import { modShortcutLabel } from '../../../utils/shortcutLabels'
import { FREE_PANE_TYPE_META } from '../freePaneConstants'

interface FreePaneContextMenuProps {
  pane: FreePaneState
  x: number
  y: number
  canClose: boolean
  onClose: () => void
}

const MENU_WIDTH = 190
const SUBMENU_WIDTH = 172
/** 菜单近似高度（主菜单 3 行 + 分隔，子菜单 5 行）：超出视口时向上翻转 */
const MENU_HEIGHT_EST = 150
const SUBMENU_HEIGHT_EST = 190

const TYPE_OPTIONS: Array<Exclude<FreePaneType, 'empty'>> = ['ai', 'agent', 'file', 'web', 'mindmap', 'terminal']
const TYPE_LABELS: Record<Exclude<FreePaneType, 'empty'>, string> = {
  ai: '网页 AI',
  agent: '本地 Agent',
  file: '文件面板',
  web: '浏览器面板',
  mindmap: '思维导图',
  terminal: '终端'
}

function FreePaneContextMenu({ pane, x, y, canClose, onClose }: FreePaneContextMenuProps): JSX.Element {
  const isMaximized = useFreeWorkbenchStore((s) => s.maximizedPaneId === pane.id)
  const toggleMaximize = useFreeWorkbenchStore((s) => s.toggleMaximize)
  const setConfirmRequest = useFreeWorkbenchStore((s) => s.setConfirmRequest)

  const [typeSubmenuOpen, setTypeSubmenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const submenuRef = useRef<HTMLDivElement | null>(null)
  const typeItemRef = useRef<HTMLDivElement | null>(null)
  // 子菜单悬停展开与点击展开的防抖：移出延迟关闭，移回立即取消
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelCloseTimer = useCallback((): void => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const openSubmenu = useCallback((): void => {
    cancelCloseTimer()
    setTypeSubmenuOpen(true)
  }, [cancelCloseTimer])

  const scheduleCloseSubmenu = useCallback((): void => {
    cancelCloseTimer()
    closeTimerRef.current = setTimeout(() => setTypeSubmenuOpen(false), 140)
  }, [cancelCloseTimer])

  useEffect(() => cancelCloseTimer, [cancelCloseTimer])

  // 关闭链路：外部点击（主菜单与子菜单均豁免）、Esc、窗口失焦/缩放。
  // capture 阶段登记外部按下即关，菜单内点击经 contains 豁免不触发。
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      const node = event.target as Node | null
      if (!node) return
      if (menuRef.current?.contains(node)) return
      if (submenuRef.current?.contains(node)) return
      onClose()
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  // 定位：默认锚点右下方展开；视口右/下沿溢出时翻转，子菜单随主菜单翻转到左侧
  const position = useMemo(() => {
    const flipX = x + MENU_WIDTH > window.innerWidth - 8
    const flipY = y + MENU_HEIGHT_EST > window.innerHeight - 8
    const left = flipX ? Math.max(8, x - MENU_WIDTH) : Math.max(8, x)
    const top = flipY ? Math.max(8, y - MENU_HEIGHT_EST) : Math.max(8, y)
    const submenuFlipX = left + MENU_WIDTH + SUBMENU_WIDTH + 8 > window.innerWidth - 8
    const submenuFlipY = y + SUBMENU_HEIGHT_EST > window.innerHeight - 8
    return {
      left,
      top,
      submenuLeft: submenuFlipX ? left - SUBMENU_WIDTH - 2 : left + MENU_WIDTH - 2,
      submenuTop: submenuFlipY ? Math.max(8, window.innerHeight - SUBMENU_HEIGHT_EST - 8) : y + 42
    }
  }, [x, y])

  const itemClass =
    'w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors'

  return createPortal(
    <>
      <div
        ref={menuRef}
        style={{ left: position.left, top: position.top, width: MENU_WIDTH }}
        className="fixed z-popover liquid-glass-menu rounded-xl p-1.5 text-[12.5px] context-menu-animate select-none"
        onContextMenu={(event) => event.preventDefault()}
      >
        <button
          type="button"
          className={`${itemClass} text-gray-700 hover:bg-black/[0.05] dark:text-gray-200 dark:hover:bg-white/[0.08]`}
          onClick={() => {
            toggleMaximize(pane.id)
            onClose()
          }}
        >
          <AppIcon
            name={isMaximized ? 'compress' : 'center_focus_strong'}
            size={15}
            className="shrink-0 text-gray-500 dark:text-gray-400"
          />
          <span className="flex-1 font-medium">{isMaximized ? '还原' : '最大化'}</span>
          <span className="text-[10px] text-gray-400 shrink-0">{modShortcutLabel('m', { shift: true })}</span>
        </button>

        {/* 更换类型：悬停/点击进入子菜单；空面板无内容可损，直接置换不走确认 */}
        <div ref={typeItemRef} onMouseEnter={openSubmenu} onMouseLeave={scheduleCloseSubmenu}>
          <button
            type="button"
            className={`${itemClass} ${
              typeSubmenuOpen ? 'bg-black/[0.05] text-gray-800 dark:bg-white/[0.08] dark:text-gray-100' : 'text-gray-700 hover:bg-black/[0.05] dark:text-gray-200 dark:hover:bg-white/[0.08]'
            }`}
            onClick={openSubmenu}
          >
            <AppIcon name="refresh" size={15} className="shrink-0 text-gray-500 dark:text-gray-400" />
            <span className="flex-1 font-medium">更换类型</span>
            <AppIcon name="chevron_right" size={13} className="text-gray-400 shrink-0" />
          </button>
        </div>

        <div className="my-1 h-px bg-black/[0.06] dark:bg-white/10" onMouseEnter={() => setTypeSubmenuOpen(false)} />

        <button
          type="button"
          disabled={!canClose}
          className={`${itemClass} ${
            canClose
              ? 'text-rose-600 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/15'
              : 'text-gray-300 cursor-not-allowed dark:text-gray-600'
          }`}
          onMouseEnter={() => setTypeSubmenuOpen(false)}
          onClick={() => {
            if (!canClose) return
            onClose()
            setConfirmRequest({ kind: 'closePane', id: pane.id })
          }}
        >
          <AppIcon name="close" size={15} className="shrink-0" />
          <span className="flex-1 font-medium">关闭</span>
        </button>
      </div>

      {typeSubmenuOpen && (
        <div
          ref={submenuRef}
          style={{
            left: position.submenuLeft,
            top: Math.min(
              position.submenuTop,
              Math.max(8, (typeItemRef.current?.getBoundingClientRect().top ?? position.submenuTop) - 6)
            ),
            width: SUBMENU_WIDTH
          }}
          className="fixed z-popover liquid-glass-menu rounded-xl p-1.5 text-[12.5px] context-menu-animate select-none"
          onMouseEnter={openSubmenu}
          onMouseLeave={scheduleCloseSubmenu}
          onContextMenu={(event) => event.preventDefault()}
        >
          {TYPE_OPTIONS.map((type) => {
            const meta = FREE_PANE_TYPE_META[type]
            const isCurrent = pane.type === type
            return (
              <button
                key={type}
                type="button"
                disabled={isCurrent}
                className={`${itemClass} ${
                  isCurrent ? 'text-gray-300 cursor-not-allowed dark:text-gray-600' : 'text-gray-700 hover:bg-black/[0.05] dark:text-gray-200 dark:hover:bg-white/[0.08]'
                }`}
                onClick={() => {
                  onClose()
                  if (isCurrent) return
                  if (pane.type === 'empty') {
                    // 空面板无内容可损：与点选空面板类型卡同一入口，直接置换
                    useFreeWorkbenchStore.getState().initPaneType(pane.id, type)
                    return
                  }
                  setConfirmRequest({ kind: 'changePaneType', id: pane.id, targetType: type })
                }}
              >
                <AppIcon
                  name={meta.icon}
                  size={18}
                  className={`shrink-0 ${isCurrent ? 'text-gray-300' : meta.iconColorClass}`}
                />
                <span className="flex-1 font-medium">{TYPE_LABELS[type]}</span>
                {isCurrent && <span className="text-[10px] text-gray-400 shrink-0">当前</span>}
              </button>
            )
          })}
        </div>
      )}
    </>,
    document.body
  )
}

export default FreePaneContextMenu
