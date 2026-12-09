export interface ContextMenuItem {
  key: string
  label: string
  icon: string
  color?: string
  shortcut?: string
  disabled?: boolean
  danger?: boolean
}

export type ContextMenuEntry = ContextMenuItem | { type: 'separator' }

export interface WebviewContextMenuData {
  x: number
  y: number
  wcId: number
  items: ContextMenuEntry[]
  /** 选中纯文本（自由工作台伴读注入用；主进程随菜单事件透传，不用于其他模式行为变化） */
  selectionText?: string
  /** 右键所在页面 URL（伴读/捕获链路上下文） */
  pageURL?: string
  /** 浏览器型 webview 的 Chrome 规格菜单（P0-3）：渲染层据此跳过自由工作台伴读收口与搜索引擎文案改写 */
  browserMenu?: boolean
}

export interface WebviewContextMenuActionRequest {
  wcId: number
  actionKey: string
  data?: unknown
}

export interface WorkbenchHtmlContextMenuData {
  x: number
  y: number
  selectedText: string
  image?: {
    srcURL: string
    x: number
    y: number
  }
}
