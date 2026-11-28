// 网页面板输入与展示辅助（纯函数，无依赖）

/** 默认搜索引擎（地址栏/起始页非 URL 输入的回落），与原型「输入即搜索或直达」一致 */
export const WEB_SEARCH_ENGINE = 'https://www.bing.com/search?q='

/**
 * 规范化地址栏/起始页输入：
 * - 已带协议 → 原样；
 * - 无空格且形如域名/host:port/localhost → 补 https:// 直达；
 * - 其余 → 搜索引擎查询。
 */
export function normalizeWebInput(raw: string): string {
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
  return `${WEB_SEARCH_ENGINE}${encodeURIComponent(input)}`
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

/** 「含内容」判定：已有非空 URL 即视为有内容（含已休眠标签的落盘快照） */
export function webTabHasContent(tab: {
  url: string
  hibernatedSnapshot?: { url: string } | null
}): boolean {
  return Boolean(tab.url || tab.hibernatedSnapshot?.url)
}
