// 面板类型元数据（主/副双栏 redesign）：主栏 chrome、副栏 dock、新建菜单共用。
// 色系沿用自由工作台 FREE_PANE_TYPE_META，模式间视觉语言一致。
import type { AppIconName } from '../icons/AppIcon'
import type { KbPanelKind } from '../../store/workbenchStore'

export interface KbPanelKindMeta {
  label: string
  icon: AppIconName
  /** 裸彩色图标配色（菜单/徽章/dock 直显统一风格） */
  iconColorClass: string
}

export const KB_PANEL_KIND_META: Record<KbPanelKind, KbPanelKindMeta> = {
  ai: {
    label: '网页 AI',
    icon: 'auto_awesome',
    iconColorClass: 'text-blue-600 dark:text-blue-300'
  },
  agent: {
    label: 'Agent',
    icon: 'smart_toy',
    iconColorClass: 'text-pink-600 dark:text-pink-300'
  },
  browser: {
    label: '浏览器',
    icon: 'public',
    iconColorClass: 'text-cyan-600 dark:text-cyan-300'
  },
  mindmap: {
    label: '思维导图',
    icon: 'diagram_flow_horizontal',
    iconColorClass: 'text-indigo-600 dark:text-indigo-300'
  },
  terminal: {
    label: '终端',
    icon: 'terminal',
    iconColorClass: 'text-zinc-700 dark:text-zinc-100'
  }
}

/** 新建菜单/徽章菜单的类型遍历顺序 */
export const KB_PANEL_KIND_ORDER: KbPanelKind[] = ['ai', 'agent', 'browser', 'mindmap', 'terminal']
