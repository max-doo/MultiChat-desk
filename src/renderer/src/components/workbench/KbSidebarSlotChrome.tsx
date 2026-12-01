// 知识库侧边栏槽位 chrome（redesign：槽位与类型解耦）
//
// 两件套：
// - KbTypeBadge：类型徽章按钮 + 四类型切换菜单（类型切换=保活切换，是 redesign 的核心交互）；
// - KbSlotActions：分栏按钮（单槽时 2×2 类型网格 picker 直接定型创建）+ 槽位关闭按钮。
//
// 注入而非自持：徽章/按钮是 ReactNode，由 KbSidebarSlot 分别塞进各类型内容的
// 头部注入位（WebviewCard.headerLeading / AgentCard.headerLeading /
// ConversationMindmapPanel.headerLeading / FreeWebTabStrip.headerActions），
// 保证单行高密度头部与原型一致，不产生双行 chrome。
import { memo, useCallback } from 'react'
import CustomDropdown from '../CustomDropdown'
import { AppIcon } from '../icons/AppIcon'
import { useWorkbenchStore, type KbSlotId, type KbSlotType } from '../../store/workbenchStore'
import type { AppIconName } from '../icons/AppIcon'

interface KbSlotTypeMeta {
  label: string
  icon: AppIconName
  /** 彩色徽章底（沿用自由工作台 FREE_PANE_TYPE_META 色系，模式间视觉语言一致） */
  iconClass: string
  desc: string
}

const KB_SLOT_TYPE_META: Record<KbSlotType, KbSlotTypeMeta> = {
  ai: {
    label: '网页 AI',
    icon: 'auto_awesome',
    iconClass: 'bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300',
    desc: '网页版 AI 平台对话'
  },
  agent: {
    label: 'Agent',
    icon: 'smart_toy',
    iconClass: 'bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300',
    desc: '本地智能体，读写知识库文件'
  },
  browser: {
    label: '浏览器',
    icon: 'public',
    iconClass: 'bg-violet-50 text-violet-600 dark:bg-violet-500/15 dark:text-violet-300',
    desc: '通用网页浏览与资料查阅'
  },
  mindmap: {
    label: '思维导图',
    icon: 'diagram_flow_horizontal',
    iconClass: 'bg-teal-50 text-teal-600 dark:bg-teal-500/15 dark:text-teal-300',
    desc: '导图编辑，绑定当前文档'
  },
  terminal: {
    label: '终端',
    icon: 'terminal',
    iconClass: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-500/15 dark:text-emerald-300',
    desc: '命令行与 Agent TUI 会话'
  }
}

const KB_SLOT_TYPE_ORDER: KbSlotType[] = ['ai', 'agent', 'browser', 'mindmap', 'terminal']

/** 类型徽章按钮：彩色底+图标作类型指示，点击弹出类型菜单。
 * darkChrome：终端槽位的暗色标签条（#24262b）场景——hover 底色与文字色随暗底适配 */
export function KbTypeBadge({ slotId, type, darkChrome = false }: { slotId: KbSlotId; type: KbSlotType; darkChrome?: boolean }): JSX.Element {
  const setSlotType = useWorkbenchStore((s) => s.setSlotType)
  const meta = KB_SLOT_TYPE_META[type]
  const renderTypeRow = useCallback(
    (t: KbSlotType, close: () => void): JSX.Element => {
      const m = KB_SLOT_TYPE_META[t]
      const isCurrent = t === type
      return (
        <button
          key={t}
          type="button"
          onClick={() => {
            setSlotType(slotId, t)
            close()
          }}
          className="w-full flex items-center gap-2.5 px-2.5 py-[7px] rounded-lg text-left hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors"
        >
          <span className={`w-6 h-6 rounded-[7px] flex items-center justify-center shrink-0 ${m.iconClass}`}>
            <AppIcon name={m.icon} size={14} />
          </span>
          <span className="flex-1 min-w-0">
            <span className="block text-label font-medium text-text-primary leading-tight">{m.label}</span>
            <span className="block text-caption text-text-secondary/80 leading-tight mt-0.5">{m.desc}</span>
          </span>
          {isCurrent && <AppIcon name="check" size={14} className="text-primary shrink-0" />}
        </button>
      )
    },
    [type, setSlotType, slotId]
  )

  return (
    <CustomDropdown
      value={type}
      onChange={(t) => setSlotType(slotId, t)}
      className="relative shrink-0"
      dropdownWidth="w-56"
      hideArrow
      buttonClassName={`flex items-center justify-center w-7 h-7 rounded-lg transition-colors ${
        darkChrome ? 'hover:bg-white/10' : 'hover:bg-black/5 dark:hover:bg-white/10'
      }`}
      renderButton={() => (
        <span
          className={`w-[18px] h-[18px] rounded-[5px] flex items-center justify-center ${meta.iconClass}`}
          title={`${meta.label} · 点击切换侧边栏类型`}
        >
          <AppIcon name={meta.icon} size={12} />
        </span>
      )}
      renderContent={(close) => (
        <div className="p-1">
          {KB_SLOT_TYPE_ORDER.map((t) => renderTypeRow(t, close))}
        </div>
      )}
    />
  )
}

/** 分栏 / 关闭按钮组：单槽时分栏按钮弹类型网格直接定型创建第二槽位。
 * darkChrome：终端槽位的暗色标签条场景——图标色与 hover 态随暗底适配 */
export function KbSlotActions({ slotId, darkChrome = false }: { slotId: KbSlotId; darkChrome?: boolean }): JSX.Element {
  const slotCount = useWorkbenchStore((s) => s.sidebarSlots.length)
  const addSidebarSlot = useWorkbenchStore((s) => s.addSidebarSlot)
  const closeSidebarSlot = useWorkbenchStore((s) => s.closeSidebarSlot)
  const canSplit = slotCount < 2

  return (
    <div className="flex items-center gap-0.5 shrink-0">
      {canSplit && (
        <CustomDropdown
          value={null}
          onChange={() => undefined}
          className="relative shrink-0"
          dropdownWidth="w-52"
          hideArrow
          buttonClassName={`w-7 h-7 rounded-full flex items-center justify-center transition-all duration-200 ${
            darkChrome
              ? 'text-zinc-400 hover:text-zinc-100 hover:bg-white/10'
              : 'text-text-secondary hover:text-text-primary hover:bg-black/5 dark:hover:bg-white/10'
          }`}
          renderButton={() => <AppIcon name="view_column_2" size={20} />}
          renderContent={(close) => (
            <div className="py-1 text-[12.5px]">
              <div className="px-2.5 pt-1 pb-1.5 text-caption font-medium text-text-secondary/80 select-none">
                第二个侧边栏打开什么？
              </div>
              <div className="px-1 pb-1">
                {KB_SLOT_TYPE_ORDER.map((t) => {
                  const m = KB_SLOT_TYPE_META[t]
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        addSidebarSlot(t)
                        close()
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left transition-colors text-gray-700 dark:text-gray-200 hover:bg-black/[0.05] dark:hover:bg-white/[0.08]"
                    >
                      <span className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 ${m.iconClass}`}>
                        <AppIcon name={m.icon} size={13} />
                      </span>
                      <span className="flex-1 font-medium">{m.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        />
      )}
      <button
        type="button"
        onClick={() => closeSidebarSlot(slotId)}
        className={`w-7 h-7 rounded-full flex items-center justify-center transition-all duration-200 ${
          darkChrome
            ? 'text-zinc-400 hover:text-white hover:bg-rose-600'
            : 'text-text-secondary hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10'
        }`}
        title={slotCount === 1 ? '收起侧边栏' : '关闭该侧边栏'}
        aria-label={slotCount === 1 ? '收起侧边栏' : '关闭该侧边栏'}
      >
        <AppIcon name="close" size={16} />
      </button>
    </div>
  )
}

export default memo(KbTypeBadge)
