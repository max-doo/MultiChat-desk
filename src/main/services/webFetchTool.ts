import { createHash } from 'crypto'
import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'
import type { AgentToolResult } from '@earendil-works/pi-coding-agent'

interface WebFetchParams {
  url: string
  max_chars?: number
  offset?: number
  timeout_sec?: number
}

// new Function 逃逸 bundler 静态解析，运行时再由 Node 解析 pi/typebox/defuddle；
// 与 webSearchTool / imageGenTool / AgentSessionService.getPi() 同一模式。
// defuddle/node 子路径只导出 ESM 条件，主进程 CJS 产物下 require 会失败，必须动态 import。
const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

const DEFAULT_MAX_CHARS = 12000
const MAX_CHARS_CAP = 40000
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

function slugifyUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    const base = `${u.hostname}${u.pathname}`.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    return base.slice(0, 60) || 'page'
  } catch {
    return 'page'
  }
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

// archiveDir：抓取存档目录。按"中间产物不落工作区"的项目惯例（见 AgentTaskService 的
// task-results 迁移记录），由调用方传应用数据目录下的路径，避免污染用户工作区 git status。
export async function createWebFetchTool(archiveDir: string) {
  const { defineTool } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
    '@earendil-works/pi-coding-agent'
  )
  // typebox 是 pi 的传递依赖；运行时经 Node 解析，TS 侧无类型声明可用。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Type } = await importEsm<{ Type: any }>('typebox')

  async function fetchPage(rawUrl: string, timeoutMs: number, outerSignal: AbortSignal | undefined) {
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

  return defineTool({
    name: 'web_fetch',
    label: 'Web Fetch',
    description:
      '直接抓取指定 URL 的网页并提取正文，转换为 Markdown 返回。' +
      '本地直连、速度快（通常几秒），适合精确阅读 web_search 发现的来源链接或用户给出的 URL。' +
      '长页面分页返回：用 offset 参数续读后续片段；完整正文同时存档到本地文件。' +
      '不能执行 JavaScript，纯前端渲染（SPA）的页面可能提取不到内容。',
    promptSnippet: 'fetch a URL and extract its main content as Markdown, paginated for long pages',
    promptGuidelines: [
      'Use web_fetch when you have a specific URL to read: a link from web_search results, a URL given by the user, or a documentation page.',
      'Use web_search instead when you only have a topic/keyword and need to discover sources.',
      'When the output shows truncation ("chars X-Y of Z"), call again with offset=Y to continue reading.',
      'If the result warns about extraction quality or JS-rendered pages, do not trust partial content silently; consider web_search as a fallback for that source.',
      'The full content is archived to the archiveFile path; re-read that file with read/shell tools if you need to grep or re-inspect it.'
    ],
    parameters: Type.Object({
      url: Type.String({ description: '要抓取的完整 URL（http/https）' }),
      max_chars: Type.Optional(
        Type.Number({ description: `本次返回的最大字符数，默认 ${DEFAULT_MAX_CHARS}，上限 ${MAX_CHARS_CAP}`, minimum: 500, maximum: MAX_CHARS_CAP })
      ),
      offset: Type.Optional(
        Type.Number({ description: '从第几个字符开始返回（分页续读用），默认 0', minimum: 0 })
      ),
      timeout_sec: Type.Optional(
        Type.Number({ description: '抓取超时秒数，默认 30', minimum: 5, maximum: 120 })
      )
    }),
    outputSchema: Type.Object({
      url: Type.String(),
      finalUrl: Type.String(),
      title: Type.String(),
      totalChars: Type.Number(),
      truncated: Type.Boolean(),
      warning: Type.Optional(Type.String()),
      archiveFile: Type.Optional(Type.String())
    }),
    async execute(_toolCallId: string, params: WebFetchParams, signal: AbortSignal | undefined): Promise<AgentToolResult<Record<string, unknown>>> {
      const fail = (msg: string, extra?: Record<string, unknown>): AgentToolResult<Record<string, unknown>> => ({
        content: [{ type: 'text', text: `web_fetch 失败: ${msg}` }],
        details: { error: msg, ...extra },
        isError: true
      })

      let parsedUrl: URL
      try {
        parsedUrl = new URL(params.url)
      } catch {
        return fail(`无效 URL: ${params.url}`)
      }
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return fail(`仅支持 http/https URL，收到 ${parsedUrl.protocol}`)
      }

      const timeoutMs = (params.timeout_sec ? Math.min(params.timeout_sec, 120) : 30) * 1000

      let page: Awaited<ReturnType<typeof fetchPage>>
      try {
        page = await fetchPage(params.url, timeoutMs, signal)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (signal?.aborted) return fail('已被取消')
        if (msg.includes('abort')) return fail(`抓取超时（${Math.round(timeoutMs / 1000)}s）或连接被中断`)
        return fail(`网络请求失败: ${msg}`)
      }

      if (page.status >= 400) {
        return fail(`HTTP ${page.status}（${page.finalUrl}）`, { status: page.status })
      }

      if (isBinaryContentType(page.contentType)) {
        const type = page.contentType.split(';')[0].trim() || '未知类型'
        return fail(
          `该 URL 返回的是二进制内容（${type}），web_fetch 无法提取。` +
          (type.includes('pdf') ? 'PDF 可尝试用 shell 下载到本地后用文件工具阅读。' : '如需此文件可用 shell 下载到本地。'),
          { status: page.status, contentType: type }
        )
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
          return fail(`正文提取失败: ${msg}`, { status: page.status })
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
      // 不用固定长度阈值：短页面提取完整是合法的，误报会训练 agent 忽略全部警告。
      const warnings: string[] = []
      const blockReason = detectBlockReason(markdown)
      if (blockReason) warnings.push(blockReason)
      if (isHtml) {
        const coverage = visibleChars > 0 ? markdown.replace(/\s+/g, '').length / visibleChars : 1
        if (markdown.length === 0) {
          if (visibleChars < LOW_COVERAGE_MIN_VISIBLE) {
            warnings.push('未提取到正文且页面本身几乎没有可见文本，该页面可能依赖 JavaScript 渲染（SPA），web_fetch 无法执行 JS')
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

      const totalChars = markdown.length
      const maxChars = Math.min(Math.max(params.max_chars ?? DEFAULT_MAX_CHARS, 500), MAX_CHARS_CAP)
      const offset = Math.max(0, Math.min(params.offset ?? 0, totalChars))
      const slice = markdown.slice(offset, offset + maxChars)
      const truncated = offset + slice.length < totalChars

      // 全文落盘：与 web_search 的 replyFile 同一模式——上下文里只放截断版，
      // 精读用 read 工具翻存档文件。存档在应用数据目录而非工作区（抓取产物是中间产物，
      // 不是用户索取的交付物，落工作区会污染 git status）。
      let archiveFile: string | undefined
      if (markdown.length > 0) {
        try {
          await mkdir(archiveDir, { recursive: true })
          const hash = createHash('sha1').update(page.finalUrl).digest('hex').slice(0, 8)
          const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
          archiveFile = join(archiveDir, `${stamp}-${slugifyUrl(page.finalUrl)}-${hash}.md`)
          const headerLines = [
            `source: ${page.finalUrl}`,
            `fetched: ${new Date().toISOString()}`,
            title ? `title: ${title}` : '',
            `extractor: ${extractor}`
          ].filter((line) => line !== '')
          await writeFile(archiveFile, headerLines.join('\n') + '\n\n' + markdown, 'utf-8')
        } catch {
          archiveFile = undefined
        }
      }

      const lines: string[] = []
      const rangeEnd = offset + slice.length
      if (truncated || offset > 0) {
        lines.push(`[chars ${offset}-${rangeEnd} of ${totalChars}${truncated ? `, 续读请用 offset=${rangeEnd}` : ''}]`)
      }
      if (title) lines.push(`# ${title}`)
      lines.push(slice.length > 0 ? slice : '（无正文内容）')
      for (const warning of warnings) {
        lines.push(`\n⚠️ ${warning}`)
      }
      if (archiveFile) {
        lines.push(`\n[完整内容已存档: ${archiveFile}]`)
      }

      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        details: {
          url: params.url,
          finalUrl: page.finalUrl,
          title,
          extractor,
          status: page.status,
          totalChars,
          offset,
          returnedChars: slice.length,
          truncated,
          ...(warnings.length ? { warning: warnings.join('；') } : {}),
          ...(archiveFile ? { archiveFile } : {})
        },
        structuredContent: {
          url: params.url,
          finalUrl: page.finalUrl,
          title,
          totalChars,
          truncated,
          ...(warnings.length ? { warning: warnings.join('；') } : {}),
          ...(archiveFile ? { archiveFile } : {})
        }
      }
    }
  })
}
