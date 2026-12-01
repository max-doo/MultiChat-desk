import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'
import type { AgentToolResult } from '@earendil-works/pi-coding-agent'
import { captureWebPage, sha1Short, slugifyUrl } from './webClipCapture'

interface WebFetchParams {
  url: string
  max_chars?: number
  offset?: number
  timeout_sec?: number
}

// new Function 逃逸 bundler 静态解析，运行时再由 Node 解析 pi/typebox/defuddle；
// 与 webSearchTool / imageGenTool / AgentSessionService.getPi() 同一模式。
const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

const DEFAULT_MAX_CHARS = 12000
const MAX_CHARS_CAP = 40000

// archiveDir：抓取存档目录。按"中间产物不落工作区"的项目惯例（见 AgentTaskService 的
// task-results 迁移记录），由调用方传应用数据目录下的路径，避免污染用户工作区 git status。
// 抓取/正文提取内核与 webClipCapture 共用（web_fetch 工具与浏览器面板
// 「发送到 AI / 保存笔记」同源引擎），本工具负责分页、存档落盘与消息格式。
export async function createWebFetchTool(archiveDir: string) {
  const { defineTool } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
    '@earendil-works/pi-coding-agent'
  )
  // typebox 是 pi 的传递依赖；运行时经 Node 解析，TS 侧无类型声明可用。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Type } = await importEsm<{ Type: any }>('typebox')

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
      'The full content is archived to the archiveFile path; re-read that file with read/shell tools if you need to grep or re-inspect it.',
      'Private/loopback/reserved network addresses (localhost, 192.168.x, 169.254.169.254, etc.) are blocked by SSRF protection; do not retry them or try to bypass the block.'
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

      const timeoutSec = params.timeout_sec ? Math.min(params.timeout_sec, 120) : 30
      const captured = await captureWebPage(params.url, {
        timeoutMs: timeoutSec * 1000,
        signal
      })
      if (captured.kind !== 'ok') {
        return fail(captured.error, {
          ...(captured.status !== undefined ? { status: captured.status } : {}),
          ...(captured.contentType ? { contentType: captured.contentType } : {})
        })
      }

      const { finalUrl, title, markdown, extractor, status, warnings } = captured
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
          const hash = sha1Short(finalUrl)
          const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
          archiveFile = join(archiveDir, `${stamp}-${slugifyUrl(finalUrl)}-${hash}.md`)
          const headerLines = [
            `source: ${finalUrl}`,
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
          finalUrl,
          title,
          extractor,
          status,
          totalChars,
          offset,
          returnedChars: slice.length,
          truncated,
          ...(warnings.length ? { warning: warnings.join('；') } : {}),
          ...(archiveFile ? { archiveFile } : {})
        },
        structuredContent: {
          url: params.url,
          finalUrl,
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
