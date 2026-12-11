// Web AI 侧边栏 → 工作台的回复桥接：注入「插入/存为文档」按钮脚本、
// 挂载 console-message 监听、插入回复到活动 Markdown、另存为新文档、
// Gemini Canvas 导出（真实点击复制项 → 剪贴板 → Turndown → 新文档）。
//
// 跨 concern 边界约定：insertReplyIntoActiveMarkdown / saveReplyAsNewMarkdown
// 等文件操作 action 由宿主显式传入，本模块不读取 workbench store。

import { useRef, useEffect, useCallback } from 'react'
import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'
import type { WebviewCardRef } from '../../WebviewCard'
import { assistantReplyConfigs } from '../../../../../shared/config/selectors'
import {
  generateInsertReplyButtonScript,
  generateGeminiCanvasSaveButtonScript
} from '../../../../../shared/utils/webviewScripts'
import { defaultSelectors } from '../../../../../shared/config/selectors'

const INSERT_PREFIX = '__MC_INSERT_CURRENT__'
const SAVE_PREFIX = '__MC_SAVE_NEW__'
const CANVAS_SAVE_PREFIX = '__MC_GEMINI_CANVAS_SAVE__'

const canvasSaveTurndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-'
})
canvasSaveTurndown.use(gfm)

export interface ReplyPayload {
  platformId: string
  replyMd: string
  replyHash: string
  conversationUrl: string
  title: string
}

export interface CanvasSavePayload {
  x: number
  y: number
  title: string
}

/** 给一个 workbench 侧边栏 webview 注入按钮脚本 + 挂载 console-message 监听。 */
export function attachWorkbenchReplyButtons(
  webview: Electron.WebviewTag,
  modelId: string,
  onInsert: (p: ReplyPayload) => void,
  onSave: (p: ReplyPayload) => void,
  onCanvasSave?: (p: CanvasSavePayload) => void
): () => void {
  const cfg = assistantReplyConfigs[modelId] || {}
  const inject = (): void => {
    try {
      const modelSel = defaultSelectors.models[modelId]
      void webview.executeJavaScript(
        generateInsertReplyButtonScript(
          modelId,
          cfg,
          modelSel || ({ messageContainer: [] } as never)
        )
      ).catch(() => undefined)
      if (modelId === 'gemini') {
        void webview.executeJavaScript(generateGeminiCanvasSaveButtonScript()).catch(() => undefined)
      }
    } catch { /* webview 可能已导航 */ }
  }
  const onConsole = (e: Electron.ConsoleMessageEvent): void => {
    const msg = e.message || ''
    if (msg.startsWith(CANVAS_SAVE_PREFIX)) {
      try {
        const payload = JSON.parse(msg.slice(CANVAS_SAVE_PREFIX.length)) as CanvasSavePayload
        onCanvasSave?.(payload)
      } catch { /* 解析失败忽略 */ }
      return
    }
    const isInsert = msg.startsWith(INSERT_PREFIX)
    const isSave = msg.startsWith(SAVE_PREFIX)
    if (!isInsert && !isSave) return
    try {
      const payload = JSON.parse(msg.slice(isInsert ? INSERT_PREFIX.length : SAVE_PREFIX.length)) as ReplyPayload
      if (isInsert) onInsert(payload)
      else onSave(payload)
    } catch { /* 解析失败忽略 */ }
  }
  webview.addEventListener('dom-ready', inject)
  webview.addEventListener('did-navigate-in-page', inject)
  webview.addEventListener('console-message', onConsole)
  inject()
  return () => {
    webview.removeEventListener('dom-ready', inject)
    webview.removeEventListener('did-navigate-in-page', inject)
    webview.removeEventListener('console-message', onConsole)
  }
}

export interface UseWorkbenchReplyBridgeParams {
  mountedSidebarModels: Set<string>
  sidebarRefs: React.MutableRefObject<Map<string, WebviewCardRef>>
  insertReplyIntoActiveMarkdown: (
    replyMd: string,
    meta?: { conversationUrl?: string; platformId?: string }
  ) => Promise<{ success: boolean; error?: string }>
  saveReplyAsNewMarkdown: (
    replyMd: string,
    meta: { platformId: string; title?: string; conversationUrl?: string }
  ) => Promise<{ success: boolean; error?: string }>
}

/** 把所有已挂载平台卡的回复按钮注入与回传消费接进工作台文档。 */
export function useWorkbenchReplyBridge({
  mountedSidebarModels,
  sidebarRefs,
  insertReplyIntoActiveMarkdown,
  saveReplyAsNewMarkdown
}: UseWorkbenchReplyBridgeParams): void {
  // 防双击：同一条回复在短时间窗内只插入一次（撤回/采纳后重试已超过窗口，允许）
  const lastInsertRef = useRef<Map<string, { hash: string; at: number }>>(new Map())

  const handleInsertReply = useCallback(
    async (p: ReplyPayload): Promise<void> => {
      if (!p?.replyMd) return
      const last = lastInsertRef.current.get(p.platformId)
      if (last && last.hash === p.replyHash && Date.now() - last.at < 1500) return // 双击防抖
      lastInsertRef.current.set(p.platformId, { hash: p.replyHash, at: Date.now() })
      await insertReplyIntoActiveMarkdown(p.replyMd, {
        conversationUrl: p.conversationUrl,
        platformId: p.platformId
      })
    },
    [insertReplyIntoActiveMarkdown]
  )

  const handleSaveReply = useCallback(
    async (p: ReplyPayload): Promise<void> => {
      if (!p?.replyMd) return
      await saveReplyAsNewMarkdown(p.replyMd, {
        platformId: p.platformId,
        title: p.title,
        conversationUrl: p.conversationUrl
      })
    },
    [saveReplyAsNewMarkdown]
  )

  /**
   * Gemini Canvas「存为文档」：收到注入脚本回传的 copy 菜单项坐标后，
   * 走 sendMouseClick 真实点击原生复制项 → 轮询剪贴板 → Turndown → 存为新文档。
   */
  const handleCanvasSave = useCallback(
    async (modelId: string, p: CanvasSavePayload): Promise<void> => {
      const ref = sidebarRefs.current.get(modelId)
      const webview = ref?.getWebview?.()
      if (!webview || !window.api?.sendMouseClick) return
      const wcId = webview.getWebContentsId()
      const clipboardBefore = (await window.api.readClipboardText?.().catch(() => '')) || ''
      const click = await window.api.sendMouseClick(wcId, p.x, p.y)
      if (!click?.success) return
      // 轮询剪贴板等 Gemini 写入完成（toast 出现与否不可靠，以剪贴板变化为准）
      const deadline = Date.now() + 6000
      let md = ''
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 250))
        const html = (await window.api.readClipboardHTML?.().catch(() => '')) || ''
        const text = (await window.api.readClipboardText?.().catch(() => '')) || ''
        if (html && html.trim().length > 100 && html !== clipboardBefore) {
          try { md = canvasSaveTurndown.turndown(html).trim() } catch { /* 转 md 失败用 text */ }
          if (md) break
        }
        if (text && text.trim().length > 100 && text !== clipboardBefore) {
          md = text.trim()
          break
        }
      }
      if (!md) return
      await saveReplyAsNewMarkdown(md, {
        platformId: modelId,
        title: p.title || document.title || '',
        conversationUrl: webview.getURL?.() || ''
      })
    },
    [saveReplyAsNewMarkdown, sidebarRefs]
  )

  useEffect(() => {
    const cleanups: Array<() => void> = []
    mountedSidebarModels.forEach((modelId) => {
      const ref = sidebarRefs.current.get(modelId)
      const webview = ref?.getWebview?.()
      if (webview) {
        cleanups.push(
          attachWorkbenchReplyButtons(
            webview,
            modelId,
            (p) => void handleInsertReply(p),
            (p) => void handleSaveReply(p),
            (p) => void handleCanvasSave(modelId, p)
          )
        )
      }
    })
    return () => cleanups.forEach((fn) => fn())
  }, [mountedSidebarModels, handleInsertReply, handleSaveReply, handleCanvasSave, sidebarRefs])
}
