// 自由工作台（Free Workbench）核心共享契约
// 设计来源：docs/workbench/free-workbench-design-and-dev-plan.md 第 8.1 节

import type { TerminalShellId } from './terminal'

export type FreePaneType = 'empty' | 'ai' | 'agent' | 'file' | 'web' | 'mindmap' | 'terminal'

export type FreeLayoutNode =
  | { kind: 'leaf'; paneId: string }
  | { kind: 'split'; id: string; direction: 'row' | 'col'; ratio: number; a: FreeLayoutNode; b: FreeLayoutNode }

export interface FreeAiPaneState {
  id: string
  type: 'ai'
  modelId: string
  draft: string
  hibernatedSnapshot?: { url: string; draft: string } | null
}

export interface FreeAgentPaneState {
  id: string
  type: 'agent'
  vaultPath: string | null
  permissionMode: 'auto' | 'bypass'
  modelId?: string
  providerId?: string
  thinkingLevel?: string
  activeDocContextEnabled: boolean
  sessionId: string | null
  draft: string
}

export interface FreeFilePaneTab {
  path: string
  isPinned: boolean
  isPreview: boolean
  editorMode?: 'wysiwyg' | 'source'
}

export interface FreeFilePaneState {
  id: string
  type: 'file'
  vaultPath: string | null
  sidebarOpen: boolean
  collapsedDirs: Record<string, boolean>
  tabs: FreeFilePaneTab[]
  activeTabPath: string | null
  zoom: number
}

export interface FreeWebTab {
  id: string
  url: string
  title: string
  /** 最近一次采集的页面图标；持久化供重启和休眠标签直接展示 */
  favicon?: string
  isHibernated?: boolean
  hibernatedSnapshot?: { url: string; scrollY?: number } | null
  /** 页面缩放倍率（1 = 100%）；缺省视为 1。跨 host 导航自动重置——对齐 Chrome 按站点记忆缩放的简化版 */
  zoomFactor?: number
  /** 标签静音（随快照持久化）：LRU 卸载/休眠重建后由 FreeWebTabView 在 dom-ready 重放 setAudioMuted */
  audioMuted?: boolean
  /**
   * 来源标签 id（运行态，不持久化）：页面内 target=_blank / Ctrl+点击新开的标签记录来源，
   * 用于「插入在来源右侧连续子标签之后」与「关闭激活标签后回到来源」的 Chrome 语义。
   */
  openerTabId?: string
}

export interface FreeWebPaneState {
  id: string
  type: 'web'
  tabs: FreeWebTab[]
  activeTabId: string
}

export interface FreeMindmapPaneState {
  id: string
  type: 'mindmap'
  /** 绑定的 vault：聚合该工作区 mindmaps/ 整树进库列表；null 表示尚未绑定（可头部切换）。 */
  vaultPath: string | null
  /** 用户手动选过 vault 或默认知识库后置位：未绑定面板不再自动跟随布局内首个工作区。 */
  vaultManualOverride?: boolean
  /** 当前打开的导图 id（文件即权威，面板重开按 id 解析）。 */
  activeMindmapId: string | null
  libraryOpen: boolean
  libraryWidth: number
}

export interface FreeTerminalTab {
  id: string
  /** 预设 shell；null/缺省为系统默认（Windows=powershell）。持久化以保留用户的选择。 */
  shell: TerminalShellId | null
  /**
   * 创建时的工作目录；null=未显式指定（spawn 时回退布局工作区或主目录）。
   * 注意这不是"当前目录"：用户在 shell 里 cd 过不会被追踪，仅表达初始位置语义。
   */
  cwd: string | null
  /** 用户可辨的自定义标签（Agent 启动时写入，如 "Codex"）；未设置时按 shell + 目录推导 */
  label?: string
  /**
   * spawn 成功后回写的 PTY 会话 id（运行时态，随快照持久化但天然容忍陈旧：
   * 应用重启后旧 id 对应的进程已死，进程树查询按「不存在」直通处理）。
   * 仅知识库终端面板写入（free 宿主无进程树查询需求不回写）。
   */
  sessionId?: string
}

export interface FreeTerminalPaneState {
  id: string
  type: 'terminal'
  tabs: FreeTerminalTab[]
  activeTabId: string
}

export interface FreeEmptyPaneState {
  id: string
  type: 'empty'
}

export type FreePaneState =
  | FreeEmptyPaneState
  | FreeAiPaneState
  | FreeAgentPaneState
  | FreeFilePaneState
  | FreeWebPaneState
  | FreeMindmapPaneState
  | FreeTerminalPaneState

export interface FreeLayoutPreset {
  id: string
  name: string
  showUnifiedBar: boolean
  layout: FreeLayoutNode
  panes: Record<string, FreePaneState>
  updatedAt: number
}

/** 面板最小可读尺寸契约（设计文档第五章 Layer 1） */
export const FREE_PANE_MIN_SIZE: Record<FreePaneType, { width: number; height: number }> = {
  ai: { width: 320, height: 260 },
  agent: { width: 300, height: 260 },
  file: { width: 340, height: 240 },
  web: { width: 320, height: 240 },
  // 按库展开态取一档，不做动态档位。
  mindmap: { width: 420, height: 300 },
  terminal: { width: 360, height: 240 },
  empty: { width: 240, height: 220 }
}

/** 单布局面板总数硬上限 */
export const FREE_MAX_PANES = 4

/** 新建布局模板 */
export type FreeLayoutTemplate = 'single' | 'two_cols' | 'left_one_right_two' | 'quad'
