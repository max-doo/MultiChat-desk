// 编辑区标签栏 ↔ 侧边浏览器标签条的双向拖拽会话内共享状态
//
// 与块拖拽同一套论证（KNOWLEDGE「块拖拽与跨面板注入」）：dragover 阶段
// dataTransfer.types/getData 在保护模式下不可靠，判别拖拽来源必须走
// 同源渲染进程内的模块级内存。本应用全部 UI 同在主窗口渲染进程，
// 拖拽源与放置目标天然共享模块实例；dataTransfer 里的自定义 MIME 仅作
// 冗余与跨语义隔离（避免被文本放置点误吞自定义数据）。

/** 侧边浏览器标签拖往编辑区（移动语义） */
export const SIDEBAR_WEB_TAB_DRAG_MIME = 'application/x-multichat-sidebar-web-tab'
/** 编辑区网页标签拖往侧边浏览器（移动语义） */
export const EDITOR_WEB_TAB_DRAG_MIME = 'application/x-multichat-editor-web-tab'
/** 同面板内标签拖动排序（P1-4，移动语义）：载荷 { paneId, tabId } */
export const WEB_TAB_REORDER_MIME = 'application/x-multichat-web-tab-reorder'

export interface WebTabReorderDragPayload {
  paneId: string
  tabId: string
}

let activeWebTabReorderDrag: WebTabReorderDragPayload | null = null

export function startWebTabReorderDrag(payload: WebTabReorderDragPayload): void {
  activeWebTabReorderDrag = payload
}

export function getWebTabReorderDrag(): WebTabReorderDragPayload | null {
  return activeWebTabReorderDrag
}

export function endWebTabReorderDrag(): void {
  activeWebTabReorderDrag = null
}

export interface SidebarWebTabDragPayload {
  /** 侧边浏览器面板内的标签 id（nextFreeId 全局唯一，用于定位所属面板） */
  tabId: string
  /** dragstart 时刻的网址快照（仅冗余参考；落位语义以实时 store 快照为准） */
  url: string
}

export interface EditorWebTabDragPayload {
  /** 编辑区标签路径（__web_tab__:<tabId>） */
  tabPath: string
  /** dragstart 时刻的网址快照（仅冗余参考；落位语义以实时 store 快照为准） */
  url: string
}

let activeSidebarWebTabDrag: SidebarWebTabDragPayload | null = null
let activeEditorWebTabDrag: EditorWebTabDragPayload | null = null

export function startSidebarWebTabDrag(payload: SidebarWebTabDragPayload): void {
  activeSidebarWebTabDrag = payload
}

export function getSidebarWebTabDrag(): SidebarWebTabDragPayload | null {
  return activeSidebarWebTabDrag
}

export function endSidebarWebTabDrag(): void {
  activeSidebarWebTabDrag = null
}

export function startEditorWebTabDrag(payload: EditorWebTabDragPayload): void {
  activeEditorWebTabDrag = payload
}

export function getEditorWebTabDrag(): EditorWebTabDragPayload | null {
  return activeEditorWebTabDrag
}

export function endEditorWebTabDrag(): void {
  activeEditorWebTabDrag = null
}
