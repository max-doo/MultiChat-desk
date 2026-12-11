// 地址栏联想（Omnibox）候选合并排序纯函数（P0-2）
//
// 打分规则（方案文档）：
//   域名前缀匹配 100，标题单词前缀匹配 60，网址子串匹配 40，标题子串匹配 30；
//   书签加 25，已打开标签加 15；最近访问加分（1 天内 +20，7 天内 +10）。
// 按规范化网址去重（去掉末尾斜杠与 hash）；同网址冲突时优先级：已打开标签 > 书签 > 历史。
// 无任何文本匹配的候选（仅类型加成的）直接排除。

export type OmniboxCandidateKind = 'open-tab' | 'bookmark' | 'history'

export interface OmniboxCandidate {
  kind: OmniboxCandidateKind
  /** 去重前的稳定 id（history 条目 id / 书签节点 id / 标签 id） */
  id: string
  url: string
  title: string
  favicon?: string
  /** 历史条目的最近访问时间（毫秒）；书签/标签无此加分维度 */
  lastVisitedAt?: number
  /** open-tab 候选的标签 id（切换到此标签页动作用） */
  tabId?: string
  /** history 候选的历史条目 id（Shift+Delete 删除用） */
  historyId?: string
}

export interface RankedOmniboxCandidate extends OmniboxCandidate {
  score: number
}

/** 规范化网址：去末尾斜杠与 hash，用于跨来源去重 */
export function normalizeOmniboxUrl(raw: string): string {
  let url = raw.trim()
  if (!url) return ''
  try {
    const parsed = new URL(url)
    parsed.hash = ''
    url = parsed.toString()
  } catch {
    // 非法网址按原文处理
  }
  while (url.length > 1 && url.endsWith('/')) {
    url = url.slice(0, -1)
  }
  return url.toLowerCase()
}

function hostWithoutWww(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

/** 标题单词前缀：按非字母数字切词，任一词以查询开头即命中（中英文混排按连续字符段处理） */
function titleWordPrefixMatch(title: string, query: string): boolean {
  const words = title.toLowerCase().split(/[^\p{L}\p{N}]+/u)
  return words.some((word) => word.length > 0 && word.startsWith(query))
}

function scoreCandidate(candidate: OmniboxCandidate, query: string, now: number): number {
  const host = hostWithoutWww(candidate.url)
  const urlLower = candidate.url.toLowerCase()
  const titleLower = candidate.title.toLowerCase()

  let textScore = 0
  if (host && host.startsWith(query)) {
    textScore = 100
  } else if (titleLower && titleWordPrefixMatch(candidate.title, query)) {
    textScore = 60
  } else if (urlLower.includes(query)) {
    textScore = 40
  } else if (titleLower.includes(query)) {
    textScore = 30
  }
  if (textScore === 0) return 0

  let score = textScore
  if (candidate.kind === 'bookmark') score += 25
  if (candidate.kind === 'open-tab') score += 15
  if (candidate.kind === 'history' && typeof candidate.lastVisitedAt === 'number') {
    const ageMs = now - candidate.lastVisitedAt
    if (ageMs <= 24 * 60 * 60 * 1000) {
      score += 20
    } else if (ageMs <= 7 * 24 * 60 * 60 * 1000) {
      score += 10
    }
  }
  return score
}

const KIND_PRIORITY: Record<OmniboxCandidateKind, number> = {
  'open-tab': 3,
  bookmark: 2,
  history: 1
}

/**
 * 合并排序联想候选：打分 → 按规范化网址去重（同址保留高分+高优先级来源）→ 分数降序。
 * query 为空或全空白时返回空数组（调用方不弹列表）。
 */
export function rankOmniboxSuggestions(
  query: string,
  candidates: OmniboxCandidate[],
  limit: number,
  now: number = Date.now()
): RankedOmniboxCandidate[] {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return []

  const bestByUrl = new Map<string, RankedOmniboxCandidate>()
  for (const candidate of candidates) {
    const score = scoreCandidate(candidate, normalizedQuery, now)
    if (score <= 0) continue
    const key = normalizeOmniboxUrl(candidate.url)
    if (!key) continue
    const ranked: RankedOmniboxCandidate = { ...candidate, score }
    const existing = bestByUrl.get(key)
    if (!existing) {
      bestByUrl.set(key, ranked)
      continue
    }
    const existingPriority = KIND_PRIORITY[existing.kind]
    const candidatePriority = KIND_PRIORITY[candidate.kind]
    // 同址竞争：来源优先级先于分数（已打开标签 > 书签 > 历史）——同址保留已打开
    // 标签行才有「切换到此标签页」动作，对齐 Chrome 的 switch-to-tab 语义；
    // 同来源时分数高者保留
    if (
      candidatePriority > existingPriority ||
      (candidatePriority === existingPriority && score > existing.score)
    ) {
      bestByUrl.set(key, ranked)
    }
  }

  return [...bestByUrl.values()]
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return KIND_PRIORITY[b.kind] - KIND_PRIORITY[a.kind]
    })
    .slice(0, Math.max(1, limit))
}

/**
 * 内联补全计算：排名第一的历史/书签候选的域名（去掉 www.）以输入开头时，
 * 返回应补进输入框的剩余部分；不满足条件返回空串。
 * 已打开标签不参与补全（补全语义是"回常去网站"，不是"找已开标签"）。
 * 约束（方案）：粘贴/IME/含空格的输入由调用方过滤，本函数只校验域名形态。
 */
export function computeInlineCompletion(
  query: string,
  ranked: RankedOmniboxCandidate[]
): string {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return ''
  if (/\s/.test(normalizedQuery) || normalizedQuery.includes('/')) return ''
  const first = ranked.find((row) => row.kind === 'history' || row.kind === 'bookmark')
  if (!first) return ''
  const host = hostWithoutWww(first.url)
  if (!host || host.length <= normalizedQuery.length) return ''
  if (!host.startsWith(normalizedQuery)) return ''
  return host.slice(normalizedQuery.length)
}
