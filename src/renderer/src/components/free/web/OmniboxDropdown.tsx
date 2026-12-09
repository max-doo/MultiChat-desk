// 地址栏联想下拉列表（P0-2）：首行默认动作 + 已打开标签/书签/历史候选行
//
// 交互规格（方案文档）：
// - 首行固定为当前输入的默认动作（直达网址=地球图标 / 搜索=放大镜图标），只显示用户输入；
// - 候选行显示图标、标题与灰色域名+路径；书签行右侧星标，已打开标签行右侧切换图标；
// - ↑/↓ 高亮行同步预览输入框；行点击在当前标签打开，中键后台新开；
// - 行级 onMouseDown preventDefault 防止点击前输入框先失焦。
// 定位：portal 到 body、按锚点矩形 fixed 布局——输入容器是圆角裁剪盒，
// 内部绝对定位会被圆角与高度裁剪，且下拉高度远超输入框。
import { memo, type MouseEvent as ReactMouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '../../icons/AppIcon'
import type { RankedOmniboxCandidate } from './omniboxRanking'
import type { OmniboxDropdownState } from './useOmniboxController'

function rowHostAndPath(url: string): string {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.replace(/^www\./i, '')
    const path = `${parsed.pathname}${parsed.search}`.replace(/\/$/, '')
    return path && path !== '/' ? `${host}${path}` : host
  } catch {
    return url
  }
}

function RowFavicon({ row }: { row: RankedOmniboxCandidate }): JSX.Element {
  if (row.favicon) {
    return (
      <img
        src={row.favicon}
        alt=""
        className="w-[14px] h-[14px] rounded-[3px] shrink-0 object-contain"
        draggable={false}
      />
    )
  }
  // 无图标的候选按类型给占位：已打开标签=窗口轮廓，书签=空心星，历史=时钟
  const iconName = row.kind === 'open-tab' ? 'web_asset' : row.kind === 'bookmark' ? 'star' : 'history'
  return (
    <span className="w-[14px] h-[14px] shrink-0 flex items-center justify-center text-gray-400">
      <AppIcon name={iconName} size={13} />
    </span>
  )
}

export interface OmniboxDropdownProps {
  state: OmniboxDropdownState
  /** 输入容器的锚点矩形（下拉宽度与其一致，顶边贴容器下沿） */
  anchorRect: { left: number; right: number; bottom: number }
}

function OmniboxDropdownInner({ state, anchorRect }: OmniboxDropdownProps): JSX.Element {
  const handleRowMouseDown = (e: ReactMouseEvent): void => {
    // 阻止输入框失焦——失焦即收起，行点击会落空
    e.preventDefault()
  }

  const rowClass = (selected: boolean): string =>
    `group w-full flex items-center gap-2 px-2.5 h-8 text-left cursor-pointer select-none ${
      selected ? 'bg-primary/10' : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
    }`

  const width = Math.max(200, anchorRect.right - anchorRect.left)
  return createPortal(
    <div
      className="fixed z-popover pt-1"
      style={{
        left: Math.max(8, Math.min(anchorRect.left, window.innerWidth - width - 8)),
        top: anchorRect.bottom,
        width
      }}
      role="listbox"
      aria-label="地址联想"
    >
      <div className="liquid-glass-menu rounded-xl py-1 overflow-hidden shadow-lg">
        {/* 首行：默认动作（直达网址/搜索） */}
        <div
          role="option"
          aria-selected={state.selectedIndex === 0}
          className={rowClass(state.selectedIndex === 0)}
          onMouseDown={handleRowMouseDown}
          onMouseEnter={() => state.onHighlight(0)}
          onClick={() => state.onPick(0, 'current')}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault()
              state.onPick(0, 'background-tab')
            }
          }}
        >
          <span className="w-[14px] h-[14px] shrink-0 flex items-center justify-center text-gray-500">
            <AppIcon name={state.defaultIsUrl ? 'public' : 'search'} size={13} />
          </span>
          <span className="flex-1 min-w-0 truncate text-label text-gray-800 dark:text-gray-200 font-mono">
            {state.defaultText}
          </span>
        </div>

        {state.rows.map((row, index) => {
          const rowIndex = index + 1
          const selected = state.selectedIndex === rowIndex
          return (
            <div
              key={row.id}
              role="option"
              aria-selected={selected}
              className={rowClass(selected)}
              onMouseDown={handleRowMouseDown}
              onMouseEnter={() => state.onHighlight(rowIndex)}
              onClick={() => state.onPick(rowIndex, 'current')}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  state.onPick(rowIndex, 'background-tab')
                }
              }}
            >
              <RowFavicon row={row} />
              <span className="min-w-0 shrink truncate text-label text-gray-800 dark:text-gray-200 max-w-[55%]">
                {row.title || rowHostAndPath(row.url)}
              </span>
              <span className="flex-1 min-w-0 truncate text-caption text-gray-400 dark:text-gray-500">
                {rowHostAndPath(row.url)}
              </span>
              {row.kind === 'bookmark' && (
                <AppIcon name="star" size={12} className="text-primary/70 shrink-0" fill="currentColor" />
              )}
              {row.kind === 'open-tab' && (
                <span title="切换到此标签页" className="shrink-0 flex items-center text-gray-400">
                  <AppIcon name="web_asset" size={12} />
                </span>
              )}
            </div>
          )
        })}
      </div>
    </div>,
    document.body
  )
}

const OmniboxDropdown = memo(OmniboxDropdownInner)
export default OmniboxDropdown
