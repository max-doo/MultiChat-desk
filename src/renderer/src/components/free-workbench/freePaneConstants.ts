// 自由工作台面板共享常量与展示元数据
import type { FreePaneState, FreePaneType } from '../../../../shared/types/freeWorkbench'
import type { AppIconName } from '../icons/AppIcon'
import { useAppStore } from '../../store/appStore'

/** 分割条占位宽度（px），与 computeLayoutRects 的 gap 参数一致 */
export const FREE_LAYOUT_GAP = 12

/** 布局缩略图内部间隙（% 单位，对应 100×100 虚拟坐标系） */
export const FREE_THUMB_GAP = 4

/**
 * 文件面板侧栏分隔条的净占位宽度（px）：
 * splitter 元素 w-[9px] -ml-[4px]，净向右挤出编辑器列 5px——
 * header 标签插槽列宽需按 sidebarWidth + 此值计算，才能与编辑器列的 border-l 像素对齐。
 */
export const FREE_FILE_SPLITTER_NET_WIDTH = 5

/**
 * 文件面板侧栏自动收起的面板宽度阈值（px）：
 * 面板容器宽度低于此值时侧栏自动收起，把空间让给编辑预览区；
 * 用户在窄面板中手动展开则尊重用户操作，不再自动收起（直到面板拉宽重置）。
 * 只自动收起、不自动展开——展开与否由用户显式决定。
 */
export const FREE_FILE_SIDEBAR_AUTO_COLLAPSE_WIDTH = 540

export interface FreePaneTypeMeta {
  label: string
  icon: AppIconName
  /** 裸图标颜色（无底色嵌套方块），菜单/头部/空态选择卡统一风格 */
  iconColorClass: string
  badgeClass: string
}

export const FREE_PANE_TYPE_META: Record<FreePaneType, FreePaneTypeMeta> = {
  empty: {
    label: '待选',
    icon: 'add',
    iconColorClass: 'text-gray-400',
    badgeClass: 'bg-gray-100 text-gray-500 dark:bg-white/10 dark:text-gray-400'
  },
  ai: {
    label: 'AI',
    icon: 'auto_awesome',
    iconColorClass: 'text-primary',
    badgeClass: 'bg-blue-50 text-primary dark:bg-blue-400/15 dark:text-blue-300'
  },
  agent: {
    label: 'Agent',
    icon: 'smart_toy',
    iconColorClass: 'text-pink-600',
    badgeClass: 'bg-pink-50 text-pink-700 dark:bg-pink-400/15 dark:text-pink-300'
  },
  file: {
    label: '文件',
    icon: 'folder',
    iconColorClass: 'text-amber-600',
    badgeClass: 'bg-amber-50 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300'
  },
  web: {
    label: '浏览器',
    icon: 'public',
    iconColorClass: 'text-cyan-600',
    badgeClass: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-400/15 dark:text-cyan-300'
  },
  mindmap: {
    label: '导图',
    icon: 'diagram_flow_horizontal',
    iconColorClass: 'text-indigo-600',
    badgeClass: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-400/15 dark:text-indigo-300'
  },
  terminal: {
    label: '终端',
    icon: 'terminal',
    iconColorClass: 'text-zinc-700 dark:text-zinc-100',
    badgeClass: 'bg-zinc-200/80 text-zinc-800 dark:bg-white/10 dark:text-zinc-200'
  }
}

/** 面板展示名：布局管理浮层缩略块与确认弹窗共用 */
export function getFreePaneTitle(pane: FreePaneState): string {
  if (pane.type === 'empty') return '空面板'
  if (pane.type === 'ai') {
    const model = useAppStore.getState().models.find((m) => m.id === pane.modelId)
    return model?.name || pane.modelId
  }
  if (pane.type === 'agent') return '本地 Agent'
  if (pane.type === 'file') return '文件工作区'
  if (pane.type === 'mindmap') return '思维导图'
  if (pane.type === 'terminal') return '终端'
  return '浏览器面板'
}
