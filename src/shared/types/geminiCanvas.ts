/** Gemini Deep Research Canvas 直接抓取链路的跨进程数据契约。 */

/** 主框架页内脚本返回的引用来源条目 */
export interface GeminiCanvasSourceItem {
  index: number
  href: string
  domain: string
  title: string
}

/** 主框架页内脚本返回的 Canvas 正文抓取包 */
export interface GeminiCanvasMainFramePayload {
  found: boolean
  /** 已做占位符替换（插图/表格/引用脚注）的正文根节点 outerHTML */
  reportHtml?: string
  sources?: GeminiCanvasSourceItem[]
  figureCount?: number
  tableCount?: number
  citationCount?: number
  canvasTitle?: string
  url?: string
}

/** OOPIF 插图帧抓取结果：HTML 原样带回，Base64 图片由渲染层落盘后改写 */
export interface GeminiCanvasFigureFrame {
  html: string
  url: string
  title: string
  screenY: number
}

/** 主进程 CDP 汇总后的整包返回 */
export interface GeminiCanvasExtractedData {
  reportHtml: string
  sources: GeminiCanvasSourceItem[]
  canvasTitle: string
  pageUrl: string
  figureCount: number
  tableCount: number
  citationCount: number
  figures: GeminiCanvasFigureFrame[]
}
