// 「打开新面板」菜单内容（主/副双栏 redesign）：dock [+] 与主栏分栏按钮（清单空时）共用。
//
// 规则（dev-plan dock 交互一节，按用户反馈收敛）：
// - 平铺单清单不分组：AI 单条目「网页 AI」标注可多开（平台选择在面板内下拉完成）；
// - Agent 新会话不限量（多开会话实例）；
// - 浏览器/终端/思维导图是单例：已开时点选 = 把既有实例移入/激活到副栏（非禁用死操作）。
// 新面板统一落副栏并激活（createKbPanel 默认 place='secondary'）。
import { useWorkbenchStore, type KbPanelKind } from '../../store/workbenchStore'
import { AppIcon } from '../icons/AppIcon'
import { KB_PANEL_KIND_META } from './kbPanelMeta'

const SINGLETON_KINDS: Array<{ kind: KbPanelKind; suffix?: string }> = [
  { kind: 'agent', suffix: '新会话' },
  { kind: 'browser' },
  { kind: 'terminal' },
  { kind: 'mindmap' }
]

export function renderKbNewPanelMenu(close: () => void): JSX.Element {
  return <KbNewPanelMenuContent close={close} />
}

function KbNewPanelMenuContent({ close }: { close: () => void }): JSX.Element {
  const panels = useWorkbenchStore((s) => s.kbPanels)
  const createKbPanel = useWorkbenchStore((s) => s.createKbPanel)
  const movePanelToSecondary = useWorkbenchStore((s) => s.movePanelToSecondary)

  const openPanel = (kind: KbPanelKind, platform?: string): void => {
    createKbPanel(kind, { platform })
    close()
  }

  return (
    <div className="py-1 text-[12.5px] max-h-[70vh] overflow-y-auto">
      <div className="px-1 pb-1">
        {(() => {
          const meta = KB_PANEL_KIND_META.ai
          return (
            <button
              type="button"
              onClick={() => openPanel('ai')}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors text-gray-700 dark:text-gray-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            >
              <AppIcon name={meta.icon} size={18} className={`shrink-0 ${meta.iconColorClass}`} />
              <span className="flex-1 font-medium">
                {meta.label}
                <span className="text-caption text-text-secondary/70 ml-1.5">可多开</span>
              </span>
            </button>
          )
        })()}
        {SINGLETON_KINDS.map(({ kind, suffix }) => {
          const meta = KB_PANEL_KIND_META[kind]
          const isSingleton = kind !== 'agent'
          // 单例已开时不再禁用：点选 = 把既有实例移入/激活到副栏（用户意图就是在这里用它），
          // 禁用态把一条合法路径改成了死操作
          const existing = isSingleton
            ? Object.values(panels).find((p) => p.kind === kind)
            : undefined
          return (
            <button
              key={kind}
              type="button"
              onClick={() => {
                if (existing) {
                  movePanelToSecondary(existing.id)
                  close()
                } else {
                  openPanel(kind)
                }
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors text-gray-700 dark:text-gray-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
            >
              <AppIcon name={meta.icon} size={18} className={`shrink-0 ${meta.iconColorClass}`} />
              <span className="flex-1 font-medium">
                {meta.label}
                {suffix && <span className="text-caption text-text-secondary/70 ml-1.5">{suffix}</span>}
              </span>
              {existing && <span className="text-caption text-text-secondary/70 shrink-0">已打开</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}
