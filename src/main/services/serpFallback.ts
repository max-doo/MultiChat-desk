// web_search 的直连搜索引擎兜底：auto 模式下所有 AI 平台都不可用（无候选/认证全部失败）时，
// 直接抓搜索引擎结果页，给 Agent 返回结构化的链接+摘要列表，由 Agent 自行综合并可用
// web_fetch 深入阅读原文。不走 AI 平台，因此始终可用、秒回、不消耗平台额度；
// 代价是没有平台模型的综合回答，时效性判断与冲突取舍全部交给调用方 Agent。
//
// 主用 DuckDuckGo HTML 端点（无需登录、无 JS 渲染依赖），Bing 作备份。
// DDG 对部分 IP 有间歇性反爬（202 空页），故带退避重试；两引擎都失败才报错。
// 纯正则解析、无新依赖：SERP 结构偶发变动会表现为一侧解析为空并自然降级到另一侧，
// 风险可接受，不为一个兜底引入 HTML 解析库。

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

const FETCH_TIMEOUT_MS = 12_000
const MAX_RESULTS = 10

export interface SerpResultItem {
  title: string
  url: string
  snippet: string
}

export interface SerpFallbackResult {
  engine: string
  results: SerpResultItem[]
}

function stripHtml(text: string): string {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&ensp;|&#8194;/g, ' ')
    .replace(/&#0183;|&#183;|&middot;/g, '·')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// DDG 结果链接是 //duckduckgo.com/l/?uddg=<urlencoded> 跳转壳，剥出真实目标地址。
function unwrapDdgUrl(href: string): string {
  const uddg = href.match(/[?&]uddg=([^&]+)/)
  if (uddg) {
    try {
      return decodeURIComponent(uddg[1])
    } catch {
      return href
    }
  }
  return href
}

function parseDdgHtml(html: string): SerpResultItem[] {
  const results: SerpResultItem[] = []
  const blocks = html.split(/<div class="result results_links/)
  for (const block of blocks.slice(1)) {
    const link = block.match(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/)
    if (!link) continue
    const url = unwrapDdgUrl(link[1])
    if (!/^https?:\/\//.test(url)) continue
    const snippet = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/)
    results.push({
      title: stripHtml(link[2]),
      url,
      snippet: snippet ? stripHtml(snippet[1]) : ''
    })
    if (results.length >= MAX_RESULTS) break
  }
  return results
}

function parseBing(html: string): SerpResultItem[] {
  const results: SerpResultItem[] = []
  const parts = html.split('<li class="b_algo"')
  for (const part of parts.slice(1)) {
    const heading = part.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)
    if (!heading) continue
    const anchor = heading[1].match(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/)
    if (!anchor) continue
    const url = anchor[1]
    if (!/^https?:\/\//.test(url)) continue
    const paragraph = part.match(/<p[^>]*>([\s\S]*?)<\/p>/)
    results.push({
      title: stripHtml(anchor[2]),
      url,
      snippet: paragraph ? stripHtml(paragraph[1]) : ''
    })
    if (results.length >= MAX_RESULTS) break
  }
  return results
}

async function fetchSerp(url: string, retries: number): Promise<string | null> {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent': USER_AGENT,
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      })
      // DDG 反爬间歇性返回 202 空页，只认 200 实体
      if (response.status === 200) {
        const text = await response.text()
        if (text.length > 2000) return text
      }
    } catch {
      // 网络异常按失败重试
    }
    if (attempt < retries - 1) {
      await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)))
    }
  }
  return null
}

// 执行直连搜索。返回 null 表示两引擎都不可用/解析为空，调用方据此报错。
export async function serpSearch(query: string): Promise<SerpFallbackResult | null> {
  const encoded = encodeURIComponent(query)

  const ddgHtml = await fetchSerp(`https://html.duckduckgo.com/html/?q=${encoded}`, 2)
  if (ddgHtml) {
    const results = parseDdgHtml(ddgHtml)
    if (results.length) return { engine: 'duckduckgo', results }
  }

  const bingHtml = await fetchSerp(`https://www.bing.com/search?q=${encoded}&count=10`, 2)
  if (bingHtml) {
    const results = parseBing(bingHtml)
    if (results.length) return { engine: 'bing', results }
  }

  return null
}

// 把 SERP 结果渲染成 Agent 可直接综合的 Markdown 文本。
export function formatSerpAnswer(query: string, engine: string, results: SerpResultItem[]): string {
  const lines = [
    `> 以下结果来自直连搜索引擎（${engine}），未经 AI 平台综合。` +
      `请根据标题与摘要自行判断时效性与可信度，需要正文细节时用 web_fetch 打开原文链接。`,
    '',
    `搜索词：${query}`,
    ''
  ]
  results.forEach((item, index) => {
    lines.push(`${index + 1}. [${item.title}](${item.url})`)
    if (item.snippet) lines.push(`   ${item.snippet}`)
    lines.push('')
  })
  return lines.join('\n').trimEnd()
}
