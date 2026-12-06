/**
 * list_models 工具的输出装配：纯文本格式化，不触碰运行时状态。
 *
 * 设计背景：用户可能登录多家供应商、可用模型上百个，全量 dump 一次吃掉几千
 * token 且稀释注意力，因此采用分层披露——默认视图只给活跃模型 + 活跃供应商
 * 兄弟模型 + 收藏/最近（用户意图已沉淀在这两份清单里）+ 其余供应商计数；
 * provider/search 两个形态覆盖"按家展开"和"按名找"。所有清单只列已启用且
 * 已配置凭证的 chat 模型：无法实际承接派发的条目对模型选型是纯噪声。
 */

import type { Model, Api } from '@earendil-works/pi-ai'

export interface ModelListingInput {
  /** 与 Worker 继承同一解析路径的父会话活跃模型；undefined = 无可用模型。 */
  active: Model<Api> | undefined
  /** 活跃模型所属供应商 id（active 为 undefined 时为空串）。 */
  activeProviderId: string
  /** 已启用供应商的全部可用 chat 模型（调用方已按凭证过滤）。 */
  models: readonly Model<Api>[]
  favorites: readonly { providerId: string; modelId: string }[]
  recent: readonly { providerId: string; modelId: string }[]
}

export interface ModelListingParams {
  provider?: string
  search?: string
}

/** 单供应商展开的行数上限：聚合网关一家可能几十上百个，截断并引导 search。 */
const PROVIDER_LIST_CAP = 30
const SEARCH_RESULT_CAP = 20

export function formatModelListing(input: ModelListingInput, params: ModelListingParams): string {
  const providerParam = params.provider?.trim()
  const searchParam = params.search?.trim()
  if (searchParam) return formatSearchView(input, searchParam)
  if (providerParam) return formatProviderView(input, providerParam)
  return formatDefaultView(input)
}

function fullId(model: Model<Api>): string {
  return `${model.provider}/${model.id}`
}

function modelLine(model: Model<Api>, activeFullId: string): string {
  const tags: string[] = []
  if (model.contextWindow > 0) tags.push(`ctx ${formatTokenCount(model.contextWindow)}`)
  const { input, output } = model.cost
  if (input > 0 || output > 0) tags.push(`$${formatPrice(input)}/$${formatPrice(output)}`)
  if (model.reasoning) tags.push('reasoning')
  if (model.input.includes('image')) tags.push('vision')
  const activeMark = fullId(model) === activeFullId ? '（当前）' : ''
  const suffix = tags.length ? ` · ${tags.join(' · ')}` : ''
  return `${fullId(model)}${activeMark}${suffix}`
}

function formatTokenCount(tokens: number): string {
  return tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens)
}

function formatPrice(perMillion: number): string {
  return Number.isInteger(perMillion) ? String(perMillion) : perMillion.toFixed(2)
}

function activeFullId(input: ModelListingInput): string {
  return input.active ? fullId(input.active) : ''
}

function formatDefaultView(input: ModelListingInput): string {
  const lines: string[] = []
  lines.push(
    input.active
      ? `当前模型（Worker 缺省继承）：${fullId(input.active)}`
      : '当前模型：（无可用模型——所有供应商未配置凭证或已停用）'
  )

  if (input.activeProviderId) {
    const siblings = input.models.filter((model) => model.provider === input.activeProviderId)
    const { shown, omitted } = capList(siblings, PROVIDER_LIST_CAP)
    lines.push('', `${input.activeProviderId}（${siblings.length} 个可用）：`)
    for (const model of shown) lines.push(`- ${modelLine(model, activeFullId(input))}`)
    if (omitted > 0) lines.push(`…还有 ${omitted} 个，用 search 参数按关键词缩小范围`)
  }

  const seen = new Set<string>()
  const favoriteLines: string[] = []
  const recentLines: string[] = []
  for (const entry of input.favorites) {
    const model = input.models.find((m) => m.provider === entry.providerId && m.id === entry.modelId)
    if (!model) continue
    seen.add(fullId(model))
    favoriteLines.push(`- ${modelLine(model, activeFullId(input))}`)
  }
  for (const entry of input.recent) {
    const model = input.models.find((m) => m.provider === entry.providerId && m.id === entry.modelId)
    if (!model || seen.has(fullId(model))) continue
    seen.add(fullId(model))
    recentLines.push(`- ${modelLine(model, activeFullId(input))}`)
  }
  const preferenceLines = [...favoriteLines, ...recentLines]
  if (preferenceLines.length) {
    lines.push('', '收藏/最近使用：')
    lines.push(...preferenceLines)
  }

  const otherCounts = countByProvider(input.models)
  const summary = [...otherCounts.entries()]
    .filter(([providerId]) => providerId !== input.activeProviderId)
    .map(([providerId, count]) => `${providerId}(${count})`)
    .join(' · ')
  if (summary) {
    lines.push('', `其余已启用供应商：${summary}`)
  }

  lines.push('', '用 provider 参数展开单个供应商，或用 search 参数按关键词检索。')
  return lines.join('\n')
}

function formatProviderView(input: ModelListingInput, providerId: string): string {
  const active = activeFullId(input)
  const lines: string[] = []
  lines.push(
    input.active
      ? `当前模型（Worker 缺省继承）：${fullId(input.active)}`
      : '当前模型：（无可用模型）'
  )

  const known = countByProvider(input.models).has(providerId)
  if (!known) {
    const available = [...countByProvider(input.models).keys()].join(' · ')
    lines.push('', `供应商 ${providerId} 不存在、已停用或没有已配置凭证的可用模型。`)
    if (available) lines.push(`可用供应商：${available}`)
    return lines.join('\n')
  }

  const models = input.models.filter((model) => model.provider === providerId)
  const { shown, omitted } = capList(models, PROVIDER_LIST_CAP)
  lines.push('', `${providerId}（${models.length} 个可用）：`)
  for (const model of shown) lines.push(`- ${modelLine(model, active)}`)
  if (omitted > 0) lines.push(`…还有 ${omitted} 个，用 search 参数按关键词缩小范围`)
  return lines.join('\n')
}

function formatSearchView(input: ModelListingInput, query: string): string {
  const active = activeFullId(input)
  const needle = query.toLowerCase()
  const hits = input.models.filter(
    (model) =>
      fullId(model).toLowerCase().includes(needle) ||
      model.name.toLowerCase().includes(needle)
  )
  const lines: string[] = []
  lines.push(
    input.active
      ? `当前模型（Worker 缺省继承）：${fullId(input.active)}`
      : '当前模型：（无可用模型）'
  )
  if (!hits.length) {
    lines.push('', `没有匹配"${query}"的可用模型。`)
    return lines.join('\n')
  }
  const { shown, omitted } = capList(hits, SEARCH_RESULT_CAP)
  lines.push('', `匹配"${query}"（${hits.length} 个）：`)
  for (const model of shown) lines.push(`- ${modelLine(model, active)}`)
  if (omitted > 0) lines.push(`…还有 ${omitted} 个，换更精确的关键词`)
  return lines.join('\n')
}

function capList<T>(list: readonly T[], cap: number): { shown: readonly T[]; omitted: number } {
  return { shown: list.slice(0, cap), omitted: Math.max(0, list.length - cap) }
}

function countByProvider(models: readonly Model<Api>[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const model of models) {
    counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1)
  }
  return counts
}
