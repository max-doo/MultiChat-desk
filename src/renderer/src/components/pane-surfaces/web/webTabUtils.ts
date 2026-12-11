// 浏览器面板输入与展示辅助（纯函数，无依赖）

/** 可选搜索引擎（起始页切换 + 全局持久化）：bing 默认，google 备选 */
export const WEB_SEARCH_ENGINES: Record<string, { label: string; urlPrefix: string }> = {
  bing: { label: '必应', urlPrefix: 'https://www.bing.com/search?q=' },
  google: { label: '谷歌', urlPrefix: 'https://www.google.com/search?q=' }
}

export const DEFAULT_WEB_SEARCH_ENGINE = 'bing'

export function webSearchEngineUrlPrefix(engine: string | undefined): string {
  return WEB_SEARCH_ENGINES[engine ?? '']?.urlPrefix ?? WEB_SEARCH_ENGINES.bing.urlPrefix
}

/**
 * 规范化地址栏/起始页输入：
 * - 已带协议 → 原样；
 * - 无空格且形如域名/host:port/localhost → 补 https:// 直达；
 * - 其余 → 搜索引擎查询。
 */
export function normalizeWebInput(raw: string, engine?: string): string {
  const input = raw.trim()
  if (!input) return ''
  if (/^https?:\/\//i.test(input)) return input
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) return input
  const looksLikeHost =
    !/\s/.test(input) &&
    (/^[^\s]+\.[^\s]{2,}$/.test(input) ||
      /^localhost(:\d+)?(\/.*)?$/i.test(input) ||
      /^[^\s]+:\d+(\/.*)?$/.test(input))
  if (looksLikeHost) return `https://${input}`
  return `${webSearchEngineUrlPrefix(engine)}${encodeURIComponent(input)}`
}

/** 提取展示用域名，失败回退原文 */
export function webDomainOf(url: string): string {
  if (!url) return ''
  try {
    return new URL(url).hostname || url
  } catch {
    return url
  }
}

/** 地址栏展示：百分号编码可读化（失败回退原文） */
export function displayUrl(url: string): string {
  if (!url) return ''
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

