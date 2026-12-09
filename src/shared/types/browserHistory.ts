// 浏览器面板历史与 favicon 缓存共享契约。
// 历史由主进程持久化，自由工作台 web 面板与知识库侧栏浏览器共用同一份数据。

export const BROWSER_HISTORY_RETENTION_OPTIONS = [7, 30, 90, 180] as const

export type BrowserHistoryRetentionDays = (typeof BROWSER_HISTORY_RETENTION_OPTIONS)[number]

export type BrowserHistoryNavigationSource = 'user' | 'agent'

export interface BrowserHistoryEntry {
  id: string
  url: string
  title: string
  lastVisitedAt: number
}

export interface BrowserHistoryDocument {
  version: 1
  retentionDays: BrowserHistoryRetentionDays
  entries: BrowserHistoryEntry[]
  updatedAt: number
}

export interface BrowserFaviconIcon {
  id: string
  source: string
  bytes: number
  createdAt: number
}

export interface BrowserFaviconOrigin {
  iconId: string
  lastSeenAt: number
}

export interface BrowserFaviconCacheDocument {
  version: 1
  origins: Record<string, BrowserFaviconOrigin>
  icons: BrowserFaviconIcon[]
  updatedAt: number
}

export interface BrowserHistoryListItem extends BrowserHistoryEntry {
  origin: string
  faviconId?: string
}

export interface BrowserHistoryRecordInput {
  url: string
  title?: string
  favicon?: string | null
}

export interface BrowserHistoryUpdateMetaInput {
  url: string
  title?: string
  favicon?: string | null
}

export interface BrowserHistoryListInput {
  query?: string
  offset?: number
  limit?: number
}

export interface BrowserHistoryListResult {
  items: BrowserHistoryListItem[]
  total: number
  hasMore: boolean
  favicons: Record<string, string>
}

export interface BrowserHistorySettings {
  retentionDays: BrowserHistoryRetentionDays
}

// ── 地址栏联想（Omnibox）──
// suggest 与 list 的区别：list 按时间排序做子串分页；suggest 按联想相关性初排，
// 优先域名前缀匹配与近期访问，供地址栏下拉直接消费。
export interface BrowserHistorySuggestInput {
  query: string
  limit?: number
}

export interface BrowserHistorySuggestItem {
  id: string
  url: string
  title: string
  lastVisitedAt: number
  /** 站点图标（favicon 缓存命中时提供，可直接作为 img src） */
  favicon?: string
}

export interface BrowserHistorySuggestResult {
  items: BrowserHistorySuggestItem[]
}
