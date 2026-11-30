// 网页正文抓取/清洗引擎：web_fetch 工具与浏览器面板「发送到 AI / 保存笔记」共用。
//
// 与 webFetchTool 的关系：本模块只做「网络抓取 + 编码解析 + defuddle 正文提取 +
// 诚实失败检测」，分页、存档落盘与工具消息格式由调用方负责。
import { createHash } from 'crypto'

// new Function 逃逸 bundler 静态解析，运行时再由 Node 解析 pi/typebox/defuddle；
// 与 webSearchTool / imageGenTool / AgentSessionService.getPi() 同一模式。
// defuddle/node 子路径只导出 ESM 条件，主进程 CJS 产物下 require 会失败，必须动态 import。
const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
// 提取覆盖率低于该比例且页面本身文本丰富时视为可疑（只剩页脚/导航碎片的典型形态）；
// 不用固定长度阈值——短页面提取完整是合法的，固定阈值会造成系统性误报。
const LOW_COVERAGE_RATIO = 0.3
const LOW_COVERAGE_MIN_VISIBLE = 600

const BLOCK_PATTERNS = [
  /enable javascript/i,
  /javascript is required/i,
  /please enable cookies/i,
  /checking your browser/i,
  /verify you are human/i,
  /just a moment/i,
  /attention required/i,
  /access denied/i,
  /403 forbidden/i
]

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

function isBinaryContentType(contentType: string): boolean {
  const type = contentType.split(';')[0].trim().toLowerCase()
  if (!type) return false
  if (type.startsWith('text/')) return false
  if (type.includes('json') || type.includes('xml') || type.includes('html')) return false
  if (type === 'application/javascript' || type === 'application/x-javascript') return false
  return true
}

function detectBlockReason(text: string): string | null {
  const head = text.slice(0, 2000)
  for (const pattern of BLOCK_PATTERNS) {
    if (pattern.test(head)) {
      return '页面疑似返回了反爬/验证拦截内容'
    }
  }
  return null
}

export function slugifyUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    const base = `${u.hostname}${u.pathname}`.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    return base.slice(0, 60) || 'page'
  } catch {
    return 'page'
  }
}

export function sha1Short(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 8)
}

// 从 content-type 头与 HTML <meta> 声明提取字符集；Node/Electron 为完整 ICU 构建，
// gbk/gb18030/big5 等 TextDecoder 标签原生可用，非法标签回退 utf-8。
// 硬编码 utf-8 会让 GBK 老站点中文静默乱码——比报错更糟。
function resolveCharset(contentType: string, rawBytes: Uint8Array): string {
  const fromHeader = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1]
  if (fromHeader) return normalizeCharset(fromHeader)
  // meta 声明只可能出现在头部，且 charset 声明本身是 ASCII 兼容字节，用 latin1 扫前 4KB 安全
  const head = new TextDecoder('latin1').decode(rawBytes.slice(0, 4096))
  const fromMeta =
    /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1] ??
    /<meta[^>]+content\s*=\s*["'][^"']*charset=([\w-]+)/i.exec(head)?.[1]
  if (fromMeta) return normalizeCharset(fromMeta)
  return 'utf-8'
}

function normalizeCharset(label: string): string {
  const normalized = label.trim().toLowerCase()
  // 常见误写纠正；其余交给 TextDecoder 自身校验，非法标签构造时抛错再回退
  if (normalized === 'gb2312') return 'gbk'
  try {
    new TextDecoder(normalized)
    return normalized
  } catch {
    return 'utf-8'
  }
}

export interface WebClipFetchResult {
  status: number
  finalUrl: string
  contentType: string
  buffer: Uint8Array
  truncatedDownload: boolean
}

export async function fetchWebPage(
  rawUrl: string,
  timeoutMs: number,
  outerSignal: AbortSignal | undefined
): Promise<WebClipFetchResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onOuterAbort = () => controller.abort()
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true })
  try {
    const response = await fetch(rawUrl, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        // Markdown-for-Agents 协商：支持的站点直接返回 Markdown，省去提取损耗
        Accept: 'text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.8, application/json;q=0.7, text/plain;q=0.6, */*;q=0.5',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'User-Agent': BROWSER_UA
      }
    })
    const contentType = response.headers.get('content-type') ?? ''
    const reader = response.body?.getReader()
    if (!reader) {
      throw new Error('响应没有可读取的内容流')
    }
    const chunks: Uint8Array[] = []
    let received = 0
    let truncatedDownload = false
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > MAX_RESPONSE_BYTES) {
        truncatedDownload = true
        chunks.push(value.slice(0, value.byteLength - (received - MAX_RESPONSE_BYTES)))
        void reader.cancel().catch(() => null)
        break
      }
      chunks.push(value)
    }
    const merged = new Uint8Array(Math.min(received, MAX_RESPONSE_BYTES))
    let written = 0
    for (const chunk of chunks) {
      merged.set(chunk, written)
      written += chunk.byteLength
    }
    return {
      status: response.status,
      finalUrl: response.url || rawUrl,
      contentType,
      buffer: merged,
      truncatedDownload
    }
  } finally {
    clearTimeout(timer)
    outerSignal?.removeEventListener('abort', onOuterAbort)
  }
}

export interface WebClipCaptureSuccess {
  kind: 'ok'
  finalUrl: string
  title: string
  markdown: string
  extractor: string
  status: number
  warnings: string[]
  totalChars: number
}

export interface WebClipCaptureFailure {
  kind: 'error'
  error: string
  status?: number
  contentType?: string
}

export type WebClipCaptureResult = WebClipCaptureSuccess | WebClipCaptureFailure

/**
 * 抓取 URL 并提取正文为 Markdown。失败返回 kind:'error' 与面向用户的错误文案；
 * 成功返回正文 + 诚实失败警告列表（调用方自行决定是否展示）。
 */
export async function captureWebPage(
  rawUrl: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<WebClipCaptureResult> {
  const timeoutMs = options.timeoutMs ?? 30000

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    return { kind: 'error', error: `无效 URL: ${rawUrl}` }
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { kind: 'error', error: `仅支持 http/https URL，收到 ${parsedUrl.protocol}` }
  }

  let page: WebClipFetchResult
  try {
    page = await fetchWebPage(rawUrl, timeoutMs, options.signal)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (options.signal?.aborted) return { kind: 'error', error: '已被取消' }
    if (msg.includes('abort')) return { kind: 'error', error: `抓取超时（${Math.round(timeoutMs / 1000)}s）或连接被中断` }
    return { kind: 'error', error: `网络请求失败: ${msg}` }
  }

  if (page.status >= 400) {
    return { kind: 'error', error: `HTTP ${page.status}（${page.finalUrl}）`, status: page.status }
  }

  if (isBinaryContentType(page.contentType)) {
    const type = page.contentType.split(';')[0].trim() || '未知类型'
    return {
      kind: 'error',
      error:
        `该 URL 返回的是二进制内容（${type}），无法提取正文。` +
        (type.includes('pdf') ? 'PDF 可尝试下载到本地后用文件工具阅读。' : '如需此文件可下载到本地。'),
      status: page.status,
      contentType: type
    }
  }

  const charset = resolveCharset(page.contentType, page.buffer)
  const rawText = new TextDecoder(charset).decode(page.buffer)
  const contentTypeLower = page.contentType.toLowerCase()
  const isHtml = contentTypeLower.includes('html') || contentTypeLower.includes('xhtml')
  const isJson = contentTypeLower.includes('json')

  let title = ''
  let markdown = ''
  let extractor = 'raw'
  let description = ''
  // 页面可见文本规模基线：用于提取覆盖率判定（短页面提取完整≠提取失败）。
  // 仅 HTML 分支在解析时填充。
  let visibleChars = 0

  if (isHtml) {
    try {
      const { parseHTML } = await importEsm<typeof import('linkedom')>('linkedom')
      const { document } = parseHTML(rawText)
      // linkedom 的 document 并非 lib.dom 的 Document，用可变记录类型做 polyfill 写入；
      // defuddle 内部依赖 linkedom 缺失的 DOM API，补齐 polyfill（同 defuddle 官方 linkedom-compat）
      const doc = document as unknown as Record<string, unknown> & { URL: string }
      if (!doc.styleSheets) doc.styleSheets = []
      const view = doc.defaultView as { getComputedStyle?: unknown } | undefined
      if (view && !view.getComputedStyle) {
        view.getComputedStyle = () => ({ display: '' })
      }
      // document.URL 决定相对链接解析与站点特化提取器匹配
      doc.URL = page.finalUrl

      // defuddle/node 的包装函数才会执行 toMarkdown 转换；根入口的类只返回 HTML。
      // markdown:true 直接把正文转成 Markdown 写进 content。
      const mod = await importEsm<{ Defuddle: (input: unknown, url?: string, options?: Record<string, unknown>) => Promise<Record<string, unknown>> }>('defuddle/node')
      const result = await mod.Defuddle(doc, page.finalUrl, { markdown: true })

      // 可见文本基线：剥离 script/style 后的 body 文本长度（script/style 是源码不是
      // 用户可读内容）。在文档克隆上测量——defuddle 可能就地 mutate 原文档，
      // 克隆测量使结果与提取顺序无关。
      try {
        const clone = (doc as unknown as { cloneNode?: (deep: boolean) => unknown }).cloneNode?.(true) as
          { querySelectorAll?: (s: string) => ArrayLike<unknown>; body?: { textContent?: string } } | undefined
        if (clone) {
          for (const el of Array.from(clone.querySelectorAll?.('script,style') ?? [])) {
            (el as { remove?: () => void }).remove?.()
          }
          visibleChars = (clone.body?.textContent ?? '').replace(/\s+/g, '').length
        }
      } catch {
        visibleChars = 0
      }

      markdown = typeof result.contentMarkdown === 'string' && result.contentMarkdown.trim()
        ? result.contentMarkdown
        : typeof result.content === 'string' ? result.content : ''
      title = typeof result.title === 'string' ? result.title : ''
      description = typeof result.description === 'string' ? result.description : ''
      extractor = typeof result.extractorType === 'string' ? result.extractorType : 'defuddle'
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { kind: 'error', error: `正文提取失败: ${msg}`, status: page.status }
    }
  } else if (isJson) {
    try {
      markdown = '```json\n' + JSON.stringify(JSON.parse(rawText), null, 2) + '\n```'
    } catch {
      markdown = rawText
    }
    title = parsedUrl.hostname
  } else {
    // text/markdown、text/plain 及未知文本类型直通
    markdown = rawText
    title = parsedUrl.hostname
  }

  markdown = markdown.trim()

  // 诚实失败检测：拦截页 / 提取覆盖率过低 / 只剩简介——明确告知而不是静默返回垃圾。
  // 不用固定长度阈值：短页面提取完整是合法的，误报会训练使用者忽略全部警告。
  const warnings: string[] = []
  const blockReason = detectBlockReason(markdown)
  if (blockReason) warnings.push(blockReason)
  if (isHtml) {
    const coverage = visibleChars > 0 ? markdown.replace(/\s+/g, '').length / visibleChars : 1
    if (markdown.length === 0) {
      if (visibleChars < LOW_COVERAGE_MIN_VISIBLE) {
        warnings.push('未提取到正文且页面本身几乎没有可见文本，该页面可能依赖 JavaScript 渲染（SPA），无法执行 JS')
      } else {
        warnings.push('页面有可见内容但未提取到正文，正文提取器在该站点上失效')
      }
    } else if (description && description.length > markdown.length) {
      warnings.push('提取内容比页面简介还短，疑似付费墙或需要登录')
    } else if (visibleChars >= LOW_COVERAGE_MIN_VISIBLE && coverage < LOW_COVERAGE_RATIO) {
      warnings.push(`提取内容仅覆盖页面可见文本的约 ${Math.round(coverage * 100)}%，可能只拿到了页面碎片（导航/页脚）或正文提取不完整`)
    }
  }
  if (page.truncatedDownload) {
    warnings.push(`响应体超过 ${Math.round(MAX_RESPONSE_BYTES / 1024 / 1024)}MB，下载已截断`)
  }

  return {
    kind: 'ok',
    finalUrl: page.finalUrl,
    title,
    markdown,
    extractor,
    status: page.status,
    warnings,
    totalChars: markdown.length
  }
}
