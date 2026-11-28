import { create } from 'zustand'

/**
 * 多 AI/总结页 webview「存为新文档」的请求态。
 *
 * 按钮注入在 webview 页面内（generateInsertReplyButtonScript, saveOnly 模式），
 * 点击经 console-message 桥回到 WebviewCard，再由这里驱动全局浮层菜单：
 * 菜单列出已知工作区（默认库 + 历史工作区），用户点选后落到该工作区根目录。
 * 放到独立 store 而不是 appStore：MainPage/SummaryPage 的 webview 都可能触发，
 * 菜单统一挂在 App 根，避免各页面重复实现。
 */

export interface SaveReplyRequest {
  platformId: string
  replyMd: string
  conversationUrl: string
  title: string
  /** 菜单锚点（宿主窗口 CSS 像素）；键盘触发/无坐标时为 null，菜单居中兜底 */
  x: number | null
  y: number | null
}

interface SaveReplyState {
  request: SaveReplyRequest | null
  openSaveMenu: (payload: SaveReplyRequest) => void
  closeSaveMenu: () => void
}

export const useSaveReplyStore = create<SaveReplyState>((set) => ({
  request: null,
  openSaveMenu: (payload) => set({ request: payload }),
  closeSaveMenu: () => set({ request: null })
}))
