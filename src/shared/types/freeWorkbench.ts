// 自由工作台（Free Workbench）核心共享契约
// 设计来源：docs/workbench/free-workbench-design-and-dev-plan.md 第 8.1 节

export type FreePaneType = 'empty' | 'ai' | 'agent' | 'file' | 'web'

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
  isHibernated?: boolean
  hibernatedSnapshot?: { url: string; scrollY?: number } | null
  /** 页面缩放倍率（1 = 100%）；缺省视为 1。跨 host 导航自动重置——对齐 Chrome 按站点记忆缩放的简化版 */
  zoomFactor?: number
}

export interface FreeWebPaneState {
  id: string
  type: 'web'
  tabs: FreeWebTab[]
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
  empty: { width: 240, height: 220 }
}

/** 单布局面板总数硬上限 */
export const FREE_MAX_PANES = 4

/** 新建布局模板 */
export type FreeLayoutTemplate = 'single' | 'two_cols' | 'left_one_right_two' | 'quad'
