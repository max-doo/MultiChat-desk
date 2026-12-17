/**
 * Markdown 代码块内嵌 HTML 预览的纯函数工具层（Node vitest 可直接测试，零 DOM/Store 依赖）。
 */
import {
  buildHtmlBridgeScript,
  HTML_PREVIEW_MESSAGE_SOURCE,
  injectHtmlAfterTag,
  injectHtmlBeforeLastTag,
  isFullHtmlDocument,
  WORKBENCH_HTML_EMBED_AUTORESIZE_QUERY,
  WORKBENCH_HTML_EMBED_FRAME_QUERY,
  WORKBENCH_HTML_EMBED_QUERY
} from '../../../../../shared/utils/workbenchHtmlEmbed'
import { buildIframeScrollbarStyle } from '../../../../../shared/utils/iframeScrollbar'

export {
  buildHtmlBridgeScript,
  HTML_PREVIEW_MESSAGE_SOURCE,
  isFullHtmlDocument
}

export type HtmlPreviewTheme = 'light' | 'dark'

/**
 * iframe 是独立文档，不能继承宿主的 CSS 变量。通用 HTML 片段只在这里保留
 * 最小默认文字色板；完整 HTML 文档仍按用户自己的颜色声明渲染。
 */
const HTML_FRAGMENT_CONTENT_PALETTE: Record<
  HtmlPreviewTheme,
  { colorScheme: HtmlPreviewTheme; foreground: string }
> = {
  light: { colorScheme: 'light', foreground: '#262626' },
  dark: { colorScheme: 'dark', foreground: '#e5e5e5' }
}

/**
 * 严格沙盒策略：仅允许脚本与表单交互，严禁 allow-same-origin / allow-top-navigation /
 * allow-popups / allow-modals，彻底隔离主渲染进程 window.api 与防止弹窗/导航劫持。
 */
export const HTML_PREVIEW_SANDBOX = 'allow-scripts allow-forms'
/** 超过 512 KiB 的内联 HTML 代码暂停自动渲染，提供显式按需渲染入口 */
export const HTML_PREVIEW_MAX_CHARS = 512 * 1024
/** 超过 2 MiB 的外部 HTML 文件嵌入暂停自动渲染，避免意外加载超大网页拖垮页面 */
export const HTML_EMBED_AUTO_RENDER_MAX_BYTES = 2 * 1024 * 1024
export const HTML_PREVIEW_DEFAULT_HEIGHT = 180
export const HTML_PREVIEW_MIN_HEIGHT = 64
/** 与 Mermaid 预览画布对齐的默认折叠最大高度 */
export const HTML_PREVIEW_FOLD_MAX_HEIGHT = 480
/** 外部 HTML 文件嵌入在尚未收到 resize 回报时的初始/兜底高度（与折叠视口对齐） */
export const HTML_EMBED_DEFAULT_HEIGHT = HTML_PREVIEW_FOLD_MAX_HEIGHT
/** 展开态最大高度上限，超长页面改为内部滚动，避免撑爆 Chromium GPU 瓦片内存 */
export const HTML_PREVIEW_MAX_EXPANDED_HEIGHT = 2400

const HTML_LANGUAGES = new Set(['html', 'htm'])

export type HtmlPreviewScrollMode = 'fit' | 'outer' | 'inner'

export interface HtmlPreviewStageMetrics {
  height: number
  frameHeight: number
  scrollMode: HtmlPreviewScrollMode
  foldable: boolean
  scrollable: boolean
}

export interface HtmlPreviewResizeMessage {
  frameId: string
  type: 'resize'
  height: number
}

export function isHtmlLanguage(language: string | null | undefined): boolean {
  if (!language) return false
  return HTML_LANGUAGES.has(language.trim().toLowerCase())
}

export function normalizeHtmlSource(source: string): string {
  return source.replace(/\r\n?/g, '\n').trim()
}

export function isHtmlSourceOversized(source: string): boolean {
  return source.length > HTML_PREVIEW_MAX_CHARS
}

export function computeHtmlPreviewStageHeight(
  naturalHeight: number | null,
  collapsed: boolean,
  defaultHeight = HTML_PREVIEW_DEFAULT_HEIGHT
): HtmlPreviewStageMetrics {
  const measured =
    typeof naturalHeight === 'number' && Number.isFinite(naturalHeight) && naturalHeight > 0
      ? Math.max(HTML_PREVIEW_MIN_HEIGHT, Math.ceil(naturalHeight))
      : defaultHeight

  if (measured <= HTML_PREVIEW_FOLD_MAX_HEIGHT) {
    return {
      height: measured,
      frameHeight: measured,
      scrollMode: 'fit',
      foldable: false,
      scrollable: false
    }
  }

  if (measured <= HTML_PREVIEW_MAX_EXPANDED_HEIGHT) {
    // +2px 容差避免 iframe 内部因子像素舍入出现 1px 滚动条（桥接脚本忽略 <=2px 变动，不会回传震荡）
    const paddedFrameHeight = Math.min(measured + 2, HTML_PREVIEW_MAX_EXPANDED_HEIGHT)
    if (collapsed) {
      return {
        height: HTML_PREVIEW_FOLD_MAX_HEIGHT,
        frameHeight: paddedFrameHeight,
        scrollMode: 'outer',
        foldable: true,
        scrollable: true
      }
    }
    return {
      height: paddedFrameHeight,
      frameHeight: paddedFrameHeight,
      scrollMode: 'fit',
      foldable: true,
      scrollable: false
    }
  }

  if (collapsed) {
    return {
      height: HTML_PREVIEW_FOLD_MAX_HEIGHT,
      frameHeight: HTML_PREVIEW_FOLD_MAX_HEIGHT,
      scrollMode: 'inner',
      foldable: true,
      scrollable: true
    }
  }
  return {
    height: HTML_PREVIEW_MAX_EXPANDED_HEIGHT,
    frameHeight: HTML_PREVIEW_MAX_EXPANDED_HEIGHT,
    scrollMode: 'inner',
    foldable: true,
    scrollable: true
  }
}

export function parseHtmlPreviewMessage(data: unknown): HtmlPreviewResizeMessage | null {
  if (!data || typeof data !== 'object') return null
  const record = data as Record<string, unknown>
  if (record.source !== HTML_PREVIEW_MESSAGE_SOURCE) return null
  if (record.type !== 'resize') return null
  if (typeof record.frameId !== 'string' || record.frameId.length === 0) return null
  if (
    typeof record.height !== 'number' ||
    !Number.isFinite(record.height) ||
    record.height <= 0 ||
    record.height > 100_000
  ) {
    return null
  }
  return {
    frameId: record.frameId,
    type: 'resize',
    height: Math.ceil(record.height)
  }
}

export function buildWorkbenchHtmlEmbedUrl(
  fileUrl: string,
  options: { frameId: string; autoResize?: boolean; version?: number | string }
): string {
  try {
    const url = new URL(fileUrl)
    url.searchParams.set(WORKBENCH_HTML_EMBED_QUERY, '1')
    url.searchParams.set(WORKBENCH_HTML_EMBED_FRAME_QUERY, options.frameId)
    url.searchParams.set(
      WORKBENCH_HTML_EMBED_AUTORESIZE_QUERY,
      options.autoResize === false ? '0' : '1'
    )
    if (options.version !== undefined && options.version !== '') {
      url.searchParams.set('v', String(options.version))
    }
    return url.toString()
  } catch {
    return fileUrl
  }
}

export function buildHtmlPreviewDocument(
  rawSource: string,
  options: { frameId: string; theme: HtmlPreviewTheme; autoResize?: boolean }
): string {
  const source = normalizeHtmlSource(rawSource)
  const bridgeScript = buildHtmlBridgeScript(options.frameId, { autoResize: options.autoResize })
  const fullDocumentScrollbarStyle = `<style data-mc-iframe-scrollbar="1">${buildIframeScrollbarStyle('light')}</style>`

  if (isFullHtmlDocument(source)) {
    // 完整 HTML 文档通常假设传统浅色画布；置于 head 最前，确保页面自身样式可无条件覆盖
    const resetStyle = '<style data-mc-html-reset="1">html,body{background-color:#ffffff;color:#111111;}</style>'
    let doc =
      injectHtmlAfterTag(source, /<head(?:\s[^>]*)?>/i, resetStyle) ??
      injectHtmlAfterTag(source, /<html(?:\s[^>]*)?>/i, resetStyle) ??
      injectHtmlAfterTag(source, /<!doctype\s+[^>]*>/i, resetStyle) ??
      `${resetStyle}${source}`

    doc =
      injectHtmlBeforeLastTag(doc, /<\/head>/i, fullDocumentScrollbarStyle) ??
      injectHtmlBeforeLastTag(doc, /<\/html>/i, fullDocumentScrollbarStyle) ??
      `${doc}${fullDocumentScrollbarStyle}`

    doc =
      injectHtmlBeforeLastTag(doc, /<\/body>/i, bridgeScript) ??
      injectHtmlBeforeLastTag(doc, /<\/html>/i, bridgeScript) ??
      `${doc}${bridgeScript}`
    return doc
  }

  const palette = HTML_FRAGMENT_CONTENT_PALETTE[options.theme]
  const scrollbarStyle = `<style data-mc-iframe-scrollbar="1">${buildIframeScrollbarStyle(options.theme)}</style>`
  const baseStyle = [
    '<style data-mc-html-base="1">',
    '*,*::before,*::after{box-sizing:border-box;}',
    `html,body{margin:0;padding:0;background:transparent;color-scheme:${palette.colorScheme};color:${palette.foreground};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"Noto Sans SC",sans-serif;font-size:14px;line-height:1.6;}`,
    'body{padding:16px;display:flow-root;}',
    'img,video,svg{max-width:100%;height:auto;}',
    '</style>'
  ].join('')

  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    baseStyle,
    scrollbarStyle,
    '</head>',
    '<body>',
    source,
    bridgeScript,
    '</body>',
    '</html>'
  ].join('')
}
