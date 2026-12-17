// 知识库面板头部 chrome 注入件（主/副双栏 redesign）。
//
// chrome 注入位设计（还原槽位时代原貌，无独立 chrome 行）：
// - 类型徽章注入到各面板自身头部的下拉控件之前（headerLeading），
//   菜单只承载类型切换 + 缓存/活动标记——主栏不提供销毁入口（销毁归副栏 dock，
//   主栏面板的退场语义是折叠/切换/移入副栏，用户实测「关闭面板」点完面对空白主栏）；
// - 分栏/关闭按钮注入头部右侧（headerActions）：
//   主栏 = [分栏切换] [折叠侧边栏 ×]；副栏 = [关闭面板 ×]（销毁实例）；
// - 面板实例永不移动/卸载，注入件只是跟随位置态重新渲染的 props，
//   不构成任何 DOM 迁移，与单容器 CSS 排序架构兼容。
import CustomDropdown from '../CustomDropdown'
import { AppIcon } from '../icons/AppIcon'
import { useWorkbenchStore, type KbPanelInstance, type KbPanelKind } from '../../store/workbenchStore'
import { KB_PANEL_KIND_META, KB_PANEL_KIND_ORDER } from './kbPanelMeta'
import { renderKbNewPanelMenu } from './KbNewPanelMenu'
import { requestDisposePanel } from './kbPanelCloseFlow'
import { useKbPanelActivityStore } from './kbPanelActivity'

/** 类型徽章下拉菜单：全类型清单（AI 单条目）+ 已缓存/活动/当前状态标记。
 *  不提供销毁入口——主栏 × 是折叠语义，实例销毁只发生在副栏 dock。 */
export function KbBadgeMenu({ close }: { close: () => void }): JSX.Element {
  const panels = useWorkbenchStore((s) => s.kbPanels)
  const kbPrimary = useWorkbenchStore((s) => s.kbPrimary)
  const switchPrimaryType = useWorkbenchStore((s) => s.switchPrimaryType)
  const activity = useKbPanelActivityStore((s) => s.active)

  const currentPanel = kbPrimary.current ? panels[kbPrimary.current] : undefined

  const pick = (kind: KbPanelKind, platform?: string): void => {
    switchPrimaryType(kind, { platform })
    close()
  }

  const trailingFor = (panelId: string | undefined, isCurrent: boolean): JSX.Element | null => {
    const bits: JSX.Element[] = []
    if (panelId && activity[panelId]) {
      bits.push(
        <span key="busy" className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
      )
    }
    if (panelId && !isCurrent) {
      bits.push(
        <span key="cached" className="text-caption text-text-secondary/70 shrink-0">已缓存</span>
      )
    }
    if (isCurrent) {
      bits.push(<AppIcon key="check" name="check" size={14} className="text-primary shrink-0" />)
    }
    if (bits.length === 0) return null
    return <span className="flex items-center gap-1.5 shrink-0">{bits}</span>
  }

  return (
    <div className="p-1 max-h-[70vh] overflow-y-auto">
      {KB_PANEL_KIND_ORDER.map((kind) => {
        const meta = KB_PANEL_KIND_META[kind]
        const cachedId = kbPrimary.cache[kind]
        if (kind !== 'ai') {
          const isCurrent = currentPanel?.kind === kind
          return (
            <button
              key={kind}
              type="button"
              onClick={() => pick(kind)}
              className="w-full flex items-center gap-2.5 px-2.5 py-[7px] rounded-lg text-left hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
            >
              <AppIcon name={meta.icon} size={19} className={`shrink-0 ${meta.iconColorClass}`} />
              <span className="flex-1 min-w-0 text-label font-medium text-text-primary leading-tight">{meta.label}</span>
              {trailingFor(cachedId !== kbPrimary.current ? cachedId : undefined, isCurrent)}
            </button>
          )
        }
        // AI 收敛为单条目（还原槽位时代语义）：平台切换在面板内下拉完成，
        // 缓存标记挂在该类型的保活实例上
        return (
          <button
            key="ai"
            type="button"
            onClick={() => pick('ai')}
            className="w-full flex items-center gap-2.5 px-2.5 py-[7px] rounded-lg text-left hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
          >
            <AppIcon name={meta.icon} size={19} className={`shrink-0 ${meta.iconColorClass}`} />
            <span className="flex-1 min-w-0 text-label font-medium text-text-primary leading-tight">{meta.label}</span>
            {trailingFor(cachedId !== kbPrimary.current ? cachedId : undefined, currentPanel?.kind === 'ai')}
          </button>
        )
      })}
    </div>
  )
}

/** 主栏类型徽章：裸彩色图标（与 dock 同风格不套底色；图标=面板类型而非具体平台——
 *  平台身份归面板内下拉，徽章与菜单条目图标同源同义），点击展开类型切换菜单。
 *  角标绿点 = 后台缓存面板有活动在跑（后台活动可见性）。
 *  darkChrome：终端面板的暗色底（#141414）适配 hover 态。 */
export function KbPanelBadge({ panel, darkChrome = false }: { panel: KbPanelInstance; darkChrome?: boolean }): JSX.Element {
  const kbPrimary = useWorkbenchStore((s) => s.kbPrimary)
  const activity = useKbPanelActivityStore((s) => s.active)

  const meta = KB_PANEL_KIND_META[panel.kind]

  const hiddenBusy = Object.values(kbPrimary.cache).some((pid) => {
    if (!pid || pid === kbPrimary.current) return false
    return activity[pid] === true
  })

  return (
    <CustomDropdown
      value={panel.kind}
      onChange={() => undefined}
      className="relative shrink-0"
      dropdownWidth="w-56"
      hideArrow
      buttonClassName={`flex items-center justify-center w-7 h-7 rounded-lg transition-colors ${
        darkChrome ? 'hover:bg-white/10' : 'hover:bg-black/5 dark:hover:bg-white/10'
      }`}
      renderButton={() => (
        <span className="relative">
          <span title={`${meta.label} · 点击切换面板类型`} className="flex items-center justify-center">
            <AppIcon name={meta.icon} size={19} className={meta.iconColorClass} />
          </span>
          {hiddenBusy && (
            <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-emerald-500" />
          )}
        </span>
      )}
      renderContent={(close) => <KbBadgeMenu close={close} />}
    />
  )
}

/** 主栏头部右侧动作组：[分栏切换] [折叠侧边栏 ×]。
 *  × = 折叠整个侧边栏（面板全部保活）——销毁走徽章菜单的「关闭面板」。 */
export function KbPrimaryPanelActions({ darkChrome = false }: { darkChrome?: boolean }): JSX.Element {
  const kbSecondary = useWorkbenchStore((s) => s.kbSecondary)
  const toggleSecondaryOpen = useWorkbenchStore((s) => s.toggleSecondaryOpen)
  const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar)

  const secondaryHasPanels = kbSecondary.order.length > 0
  const secondaryExpanded = kbSecondary.open && secondaryHasPanels

  const btnBase = darkChrome
    ? 'text-zinc-400 hover:text-zinc-100 hover:bg-white/10'
    : 'text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
  const closeBtn = darkChrome
    ? 'text-zinc-400 hover:text-white hover:bg-rose-600'
    : 'text-text-secondary hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10'

  return (
    <div className="flex items-center gap-0.5 shrink-0">
      {secondaryHasPanels ? (
        <button
          type="button"
          onClick={() => toggleSecondaryOpen()}
          className={`w-7 h-7 rounded-full flex items-center justify-center transition-all duration-200 ${
            secondaryExpanded ? 'text-primary bg-primary-fill/10' : btnBase
          }`}
          title={secondaryExpanded ? '收起副侧边栏（面板保活）' : '展开副侧边栏'}
          aria-label={secondaryExpanded ? '收起副侧边栏' : '展开副侧边栏'}
        >
          <AppIcon name="view_column_2" size={18} />
        </button>
      ) : (
        <CustomDropdown
          value={null}
          onChange={() => undefined}
          className="relative shrink-0"
          dropdownWidth="w-52"
          hideArrow
          buttonClassName={`w-7 h-7 rounded-full flex items-center justify-center transition-all duration-200 ${btnBase}`}
          renderButton={() => <AppIcon name="view_column_2" size={18} />}
          renderContent={(close) => renderKbNewPanelMenu(close)}
        />
      )}
      <button
        type="button"
        onClick={() => toggleSidebar(false)}
        className={`w-7 h-7 rounded-full flex items-center justify-center transition-all duration-200 ${closeBtn}`}
        title="折叠侧边栏"
        aria-label="折叠侧边栏"
      >
        <AppIcon name="close" size={16} />
      </button>
    </div>
  )
}

/** 副栏头部右侧动作组：[折叠副栏][关闭面板 ×]——折叠是视觉收起（dock 窄条保活），
 *  关闭是销毁该实例（终端/Agent 经确认守卫）。 */
export function KbSecondaryPanelActions({ panelId, darkChrome = false }: { panelId: string; darkChrome?: boolean }): JSX.Element {
  const toggleSecondaryOpen = useWorkbenchStore((s) => s.toggleSecondaryOpen)
  const btnBase = darkChrome
    ? 'text-zinc-400 hover:text-zinc-100 hover:bg-white/10'
    : 'text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
  const closeBtn = darkChrome
    ? 'text-zinc-400 hover:text-white hover:bg-rose-600'
    : 'text-text-secondary hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10'
  return (
    <div className="flex items-center gap-0.5 shrink-0">
      <button
        type="button"
        onClick={() => toggleSecondaryOpen(false)}
        className={`w-7 h-7 rounded-full flex items-center justify-center transition-all duration-200 ${btnBase}`}
        title="折叠副侧边栏"
        aria-label="折叠副侧边栏"
      >
        <AppIcon name="chevron_right" size={16} />
      </button>
      <button
        type="button"
        onClick={() => void requestDisposePanel(panelId)}
        className={`w-7 h-7 rounded-full flex items-center justify-center transition-all duration-200 ${closeBtn}`}
        title="关闭面板"
        aria-label="关闭面板"
      >
        <AppIcon name="close" size={16} />
      </button>
    </div>
  )
}
