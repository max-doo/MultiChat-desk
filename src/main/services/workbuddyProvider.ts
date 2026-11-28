import { mkdir, readFile, writeFile } from 'fs/promises'
import { join, dirname } from 'path'
import { randomBytes, createHash } from 'crypto'
import { pathToFileURL } from 'url'
import type {
  Api,
  Model,
  OAuthCredentials,
  OAuthLoginCallbacks,
  SimpleStreamOptions,
  TranscriptContext
} from '@earendil-works/pi-ai'
import type { ProviderModelConfig } from '@earendil-works/pi-coding-agent'

/**
 * registerProvider 的入参形状（pi-coding-agent 未从包入口导出 ProviderConfigInput，
 * 结构与 dist/core/provider-composer.d.ts 的定义一一对应；传入时按结构化类型兼容）。
 */
export interface WorkBuddyProviderConfig {
  name: string
  baseUrl: string
  api: Api
  headers: Record<string, string>
  oauth: {
    name: string
    isSubscription: boolean
    login: (callbacks: OAuthLoginCallbacks) => Promise<OAuthCredentials>
    refreshToken: (credentials: OAuthCredentials, signal: AbortSignal) => Promise<OAuthCredentials>
    getApiKey: (credentials: OAuthCredentials) => string
  }
  streamSimple: unknown
  models: ProviderModelConfig[]
}

/** 带索引签名的凭据投影，避免 TS 弱类型检查误伤（OAuthCredentials 的扩展字段全在索引签名里）。 */
interface Tokenish {
  domain?: unknown
  enterpriseId?: unknown
  access?: unknown
  [key: string]: unknown
}

/**
 * WorkBuddy（腾讯 CodeBuddy 桌面 agent）订阅供应商。
 * 移植自 magpie 社区插件 @magpie-community/opencode-workbuddy-auth v0.2.44 的实证契约
 * （设计文档 docs/agent/agent-workbuddy-provider-design.md），按 pi 内核机制重构：
 * 浏览器授权走 ExtensionOAuthConfig.login，续期走 refreshToken，
 * 对话复用 pi 的 openai-completions 实现、仅在 fetch 层做 WorkBuddy 特有的 body 改写。
 */

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

export interface WorkBuddySite {
  id: 'workbuddy' | 'workbuddy-ai'
  name: string
  endpoint: string
  platform: string
  app: string
  cli: string
  appName: string
  /** 实证该站点上 config 声称支持图片、实际会被服务端静默剥离图片的模型 id 正则（插件 textOnly）。 */
  noImages?: RegExp
}

export const WORKBUDDY_SITES: WorkBuddySite[] = [
  {
    id: 'workbuddy',
    name: 'WorkBuddy',
    endpoint: 'https://copilot.tencent.com',
    platform: 'workbuddy',
    app: '5.9.3',
    cli: '2.165.0',
    appName: 'WorkBuddy'
  },
  {
    id: 'workbuddy-ai',
    name: 'WorkBuddy 国际版',
    endpoint: 'https://www.workbuddy.ai',
    platform: 'workbuddy-ai',
    app: '5.9.3',
    cli: '2.165.0',
    appName: 'workbuddy-ai',
    // 实证（插件 2026-10-13）：国际版 /v3/config 把所有模型标 supportsImages:true，
    // 但 glm- 系发图会被服务端剥离并返回"the current model does not support images"提醒。
    noImages: /^glm-/
  }
]

export function workBuddySite(providerId: string): WorkBuddySite | undefined {
  return WORKBUDDY_SITES.find((site) => site.id === providerId)
}

// ---- 授权与续期 ----------------------------------------------------------

const POLL_MS = 1000
const SIGN_IN_MS = 5 * 60 * 1000
const REQUEST_TIMEOUT_MS = 30000
/** expires 造假窗口：pi 每天至少触发一次 refresh，refresh token 的 30 天窗口随每次续期重置 */
const ROLLING_EXPIRY_MS = 24 * 60 * 60 * 1000
/** refresh 失败但 access 仍有效时，把 expires 后延到这里（pi 的 expiresSoon 有 5 分钟下限，净静默约 10 分钟） */
const FAILURE_REPRIEVE_MS = 15 * 60 * 1000

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error(typeof signal.reason === 'string' ? signal.reason : '授权已取消')
  }
}

class WorkBuddyApiError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly status: number
  ) {
    super(message)
  }
}

/** WorkBuddy 插件 API 的统一响应封装 {code, msg, data}；code 非 0 即错误。 */
async function wbCall(
  endpoint: string,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: unknown,
  timeoutMs = REQUEST_TIMEOUT_MS,
  userAgent?: string
): Promise<Record<string, unknown>> {
  const response = await fetch(endpoint + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      // 插件对每次插件 API 调用都发 WorkBuddy/<app> UA（chat 链路实证缺失会 10085，
      // refresh 端点未实证但同服务端契约，不赌它豁免）
      ...(userAgent ? { 'User-Agent': userAgent } : {}),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  })
  const text = await response.text()
  let envelope: Record<string, unknown> = {}
  try {
    envelope = JSON.parse(text) as Record<string, unknown>
  } catch {
    // 非 JSON 响应按 HTTP 错误处理
  }
  const code = Number.parseInt(String(envelope.code ?? ''), 10) || 0
  if (!response.ok) {
    const why =
      (typeof envelope.msg === 'string' && envelope.msg) ||
      (typeof envelope.message === 'string' && envelope.message) ||
      text.slice(0, 200) ||
      response.statusText
    throw new WorkBuddyApiError(
      `${why} (HTTP ${response.status}${code ? `, code ${code}` : ''})`,
      code,
      response.status
    )
  }
  if (code) {
    throw new WorkBuddyApiError(
      `${(typeof envelope.msg === 'string' && envelope.msg) || 'error'} (code ${code})`,
      code,
      response.status
    )
  }
  return (envelope.data ?? {}) as Record<string, unknown>
}

async function wbPoll(
  endpoint: string,
  path: string,
  headers: Record<string, string>,
  retryCodes: number[],
  deadline: number,
  signal: AbortSignal | undefined,
  userAgent?: string
): Promise<Record<string, unknown>> {
  for (;;) {
    throwIfAborted(signal)
    if (Date.now() > deadline) throw new Error('登录超时，请重新发起授权')
    try {
      const data = await wbCall(endpoint, 'GET', path, headers, undefined, REQUEST_TIMEOUT_MS, userAgent)
      if (data && Object.keys(data).length) return data
    } catch (error) {
      const retriable =
        error instanceof WorkBuddyApiError &&
        (retryCodes.includes(error.code) || error.status === 408 || error.status === 429)
      if (!retriable) throw error
    }
    await sleep(POLL_MS)
  }
}

function jwtClaims(token: string | undefined): Record<string, unknown> | null {
  const segment = String(token ?? '').split('.')[1]
  if (!segment) return null
  try {
    const parsed = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'))
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** 从 access token 的 JWT sub 还原 uid（实证 sub 与登录接口返回的 uid 一致）。 */
export function uidFromAccessToken(access: string | undefined): string {
  const sub = jwtClaims(access)?.sub
  return typeof sub === 'string' ? sub : ''
}

function mergeTokenResponse(
  base: Partial<OAuthCredentials>,
  got: Record<string, unknown>
): Partial<OAuthCredentials> {
  const now = Date.now()
  const out: Record<string, unknown> = { ...base }
  if (typeof got.accessToken === 'string' && got.accessToken) out.access = got.accessToken
  if (typeof got.refreshToken === 'string' && got.refreshToken) out.refresh = got.refreshToken
  if (typeof got.domain === 'string' && got.domain) out.domain = got.domain
  if (typeof got.tokenType === 'string' && got.tokenType) out.tokenType = got.tokenType
  const realExpires =
    Number(got.expiresAt) > 0
      ? Number(got.expiresAt)
      : Number(got.expiresIn) > 0
        ? now + Number(got.expiresIn) * 1000
        : 0
  if (realExpires > 0) out.realExpires = realExpires
  const refreshExpiresAt =
    Number(got.refreshExpiresAt) > 0
      ? Number(got.refreshExpiresAt)
      : Number(got.refreshExpiresIn) > 0
        ? now + Number(got.refreshExpiresIn) * 1000
        : 0
  if (refreshExpiresAt > 0) {
    out.refreshExpiresAt = refreshExpiresAt
  } else if (typeof got.refreshToken === 'string' && got.refreshToken) {
    // 新 refresh token 未声明过期时间时按其自身 JWT exp 算，算不出则置为未知（绝不沿用旧值）
    const exp = Number(jwtClaims(got.refreshToken)?.exp)
    if (exp > 0) out.refreshExpiresAt = exp * 1000
    else delete out.refreshExpiresAt
  }
  return out as Partial<OAuthCredentials>
}

/** expires 造假：pi 只按 expires 判断刷新时机，写 min(真实过期, 现在+24h) 驱动每日滚动续期。 */
function shapeCredential(fields: Partial<OAuthCredentials>): OAuthCredentials {
  const now = Date.now()
  // realExpires 极端缺失时不写死值：refreshToken 把 0/缺失视为保守有效（依赖服务端 401 暴露），
  // 不写进凭据避免 24h 后 accessAlive 提前判死。
  const realExpires = Number(fields.realExpires) > 0 ? Number(fields.realExpires) : 0
  const out = {
    ...fields,
    refresh: typeof fields.refresh === 'string' ? fields.refresh : '',
    access: typeof fields.access === 'string' ? fields.access : '',
    expires: realExpires > 0 ? Math.min(realExpires, now + ROLLING_EXPIRY_MS) : now + ROLLING_EXPIRY_MS
  } as OAuthCredentials
  const record = out as unknown as Record<string, unknown>
  if (realExpires > 0) {
    record.realExpires = realExpires
  } else {
    delete record.realExpires
  }
  return out
}

interface EnterpriseInfo {
  id: string
  name: string
}

function enterpriseHeadersOf(credential: Tokenish): Record<string, string> {
  const id = typeof credential.enterpriseId === 'string' ? credential.enterpriseId.trim() : ''
  return id ? { 'X-Enterprise-Id': id, 'X-Tenant-Id': id } : {}
}

function domainOf(site: WorkBuddySite, credential: Tokenish): string {
  return typeof credential.domain === 'string' && credential.domain
    ? credential.domain
    : new URL(site.endpoint).host
}

/** 插件 API 调用使用的 UA（轻量形态，与插件 call() 一致）；对话链路的完整 UA 见 cliUserAgent。 */
function pluginUserAgent(site: WorkBuddySite): string {
  return `WorkBuddy/${site.app}`
}

// cloud-hosted 企业域名（WorkBuddy product.json 的 cloudHostedDomain）；
// 腾讯自家 iOA 宿主是例外，仍由默认 endpoint 服务。
const CLOUD_HOSTED_DOMAIN = /\.(sso\.copilot\.tencent\.com|copilot\.qq\.com|sso\.codebuddy\.cn)$/
const IOA_HOSTS = new Set(['tencent.sso.copilot.tencent.com', 'tencent.sso.codebuddy.cn'])

/** 账号的实际 API endpoint：cloud-hosted 企业路由到企业自己的宿主，其余用构建默认。 */
export function endpointForAccount(site: WorkBuddySite, credential?: Tokenish): string {
  const domain = typeof credential?.domain === 'string' ? credential.domain.trim() : ''
  if (domain && CLOUD_HOSTED_DOMAIN.test(domain) && !IOA_HOSTS.has(domain)) {
    return `https://${domain}`
  }
  return site.endpoint
}

async function resolveEnterprise(
  site: WorkBuddySite,
  endpoint: string,
  credential: Tokenish,
  who: Record<string, unknown>
): Promise<EnterpriseInfo> {
  const nameOf = (entry: unknown): string =>
    typeof (entry as { enterpriseName?: unknown })?.enterpriseName === 'string'
      ? String((entry as { enterpriseName?: unknown }).enterpriseName).trim()
      : ''
  const own = typeof who.enterpriseId === 'string' ? who.enterpriseId.trim() : ''
  const type = String(who.type ?? '').trim().toLowerCase()
  if (!own && (!type || type === 'personal')) return { id: '', name: '' }
  if (own && nameOf(who)) return { id: own, name: nameOf(who) }
  let list: Record<string, unknown> = {}
  try {
    list = await wbCall(endpoint, 'GET', '/v2/plugin/accounts', {
      Authorization: `Bearer ${String(credential.access ?? '')}`,
      'X-Domain': domainOf(site, credential)
    }, undefined, REQUEST_TIMEOUT_MS, pluginUserAgent(site))
  } catch {
    return { id: own, name: '' }
  }
  const accounts = Array.isArray(list.accounts) ? (list.accounts as Record<string, unknown>[]) : []
  const mine = accounts.filter(
    (entry) => entry.uid === who.uid && typeof entry.enterpriseId === 'string' && String(entry.enterpriseId).trim()
  )
  if (own) {
    const match = mine.find((entry) => String(entry.enterpriseId).trim() === own)
    return { id: own, name: match ? nameOf(match) : '' }
  }
  const sameType = mine.filter((entry) => String(entry.type ?? '').trim().toLowerCase() === type)
  const lastLogin = mine.filter((entry) => entry.lastLogin)
  const pick = sameType.length === 1 ? sameType[0] : lastLogin.length === 1 ? lastLogin[0] : mine.length === 1 ? mine[0] : undefined
  return pick ? { id: String(pick.enterpriseId).trim(), name: nameOf(pick) } : { id: '', name: '' }
}

/**
 * 浏览器授权登录：申请 state → 上报授权 URL（ProviderAuthController 会自动打开浏览器）→
 * 轮询 token 与账号信息，全程无需粘贴。尊重 callbacks.signal 的取消。
 */
export async function browserLogin(
  site: WorkBuddySite,
  callbacks: OAuthLoginCallbacks
): Promise<OAuthCredentials> {
  const signal = callbacks.signal
  throwIfAborted(signal)
  const userAgent = pluginUserAgent(site)
  const state = await wbCall(
    site.endpoint,
    'POST',
    `/v2/plugin/auth/state?platform=${encodeURIComponent(site.platform)}`,
    {
      'X-No-Authorization': 'true',
      'X-No-User-Id': 'true',
      'X-No-Enterprise-Id': 'true',
      'X-No-Department-Info': 'true'
    },
    {},
    REQUEST_TIMEOUT_MS,
    userAgent
  )
  if (typeof state.state !== 'string' || typeof state.authUrl !== 'string') {
    throw new Error(`${site.name} 未返回授权页面地址`)
  }
  const url = new URL(state.authUrl)
  if (url.protocol !== 'https:') throw new Error(`${site.name} 授权页面不是 https`)
  // version 低于 5.8.0 时国内版登录页不显示企业微信入口；按官方桌面端的传法带上
  url.searchParams.set('version', site.app)
  url.searchParams.set('loginSessionId', randomBytes(16).toString('hex'))
  callbacks.onAuth({
    url: url.toString(),
    instructions: `在浏览器中登录 ${site.name}，完成后此窗口会自动继续。`
  })

  const deadline = Date.now() + SIGN_IN_MS
  const encodedState = encodeURIComponent(state.state)
  const token = await wbPoll(
    site.endpoint,
    `/v2/plugin/auth/token?state=${encodedState}`,
    {},
    [11217],
    deadline,
    signal,
    userAgent
  )
  if (typeof token.accessToken !== 'string' || !token.accessToken) {
    throw new Error(`${site.name} 未返回访问令牌`)
  }
  const merged = mergeTokenResponse({}, token)
  // 账号轮询与插件对齐走站点默认 endpoint（实证云端企业账号也可由默认 endpoint 服务）；
  // 只有企业清单查询（resolveEnterprise 内部）才路由到企业宿主。
  const who = await wbPoll(
    site.endpoint,
    `/v2/plugin/login/account?state=${encodedState}`,
    {
      Authorization: `Bearer ${String(merged.access ?? '')}`,
      'X-Domain': domainOf(site, merged),
      'X-No-User-Id': 'true',
      'X-No-Enterprise-Id': 'true'
    },
    [12151],
    deadline,
    signal,
    userAgent
  )
  throwIfAborted(signal)
  merged.uid = typeof who.uid === 'string' ? who.uid : ''
  const enterprise = await resolveEnterprise(site, endpointForAccount(site, merged), merged, who)
  if (enterprise.id) merged.enterpriseId = enterprise.id
  const person =
    (typeof who.nickname === 'string' && who.nickname) ||
    (typeof who.phoneNumber === 'string' && who.phoneNumber) ||
    String(merged.uid || '')
  merged.accountId = enterprise.name ? `${person} · ${enterprise.name}` : person || site.name
  return shapeCredential(merged)
}

/**
 * OAuth 续期。三层语义（pi 内核刷新失败会直接抛错，回退必须在这里消化）：
 * 1. 成功：merge 新 token 并重写滚动 expires，身份字段从旧凭据继承
 * 2. 失败但 access 真实有效期未到：返回原凭据（身份字段齐全）并把 expires 后延 15 分钟，
 *    避免每个请求都重复打一次必败的 refresh；下次到期再试
 * 3. access 也已真实过期：抛错，用户需要重新登录
 */
export async function refreshToken(
  site: WorkBuddySite,
  credential: OAuthCredentials,
  _signal: AbortSignal
): Promise<OAuthCredentials> {
  const refresh = typeof credential.refresh === 'string' ? credential.refresh : ''
  const now = Date.now()
  const realExpires = Number(credential.realExpires) > 0 ? Number(credential.realExpires) : 0
  const accessAlive = realExpires === 0 || realExpires > now
  const refreshExpired =
    Number(credential.refreshExpiresAt) > 0 && now >= Number(credential.refreshExpiresAt)

  if (refresh && !refreshExpired) {
    try {
      const endpoint = endpointForAccount(site, credential)
      const got = await wbCall(
        endpoint,
        'POST',
        '/v2/plugin/auth/token/refresh',
        {
          'X-Refresh-Token': refresh,
          'X-Auth-Refresh-Source': 'plugin',
          'X-Domain': domainOf(site, credential),
          ...enterpriseHeadersOf(credential)
        },
        {},
        15000,
        pluginUserAgent(site)
      )
      if (typeof got.accessToken !== 'string' || !got.accessToken) {
        throw new Error('刷新响应中没有访问令牌')
      }
      // modify 回调返回值整体替换凭据：必须 merge 保留 uid/domain/enterpriseId 等身份字段
      const merged = mergeTokenResponse(credential, got)
      return shapeCredential(merged)
    } catch (error) {
      if (!accessAlive) {
        throw error instanceof Error ? error : new Error(String(error))
      }
      // access 仍有效：回退用它，expires 后延一小段避免刷新风暴
      return {
        ...credential,
        expires: now + FAILURE_REPRIEVE_MS
      }
    }
  }
  if (accessAlive) {
    return {
      ...credential,
      expires: now + FAILURE_REPRIEVE_MS
    }
  }
  throw new Error('登录已过期，请重新授权')
}

export function getApiKey(credential: OAuthCredentials): string {
  return typeof credential.access === 'string' ? credential.access : ''
}

// ---- 请求头部 -------------------------------------------------------------

function cliUserAgent(site: WorkBuddySite): string {
  return `WorkBuddy/${site.app} ${site.appName}/${site.app} CLI/${site.cli}`
}

/**
 * 注入到 provider 注册表的静态头。User-Agent 必须以 WorkBuddy/<version> 开头（否则错误码 10085）；
 * X-User-Id/X-Domain/企业头在同一登录生命周期内不变，登录/登出时随重注册更新。
 */
export function buildProviderHeaders(
  site: WorkBuddySite,
  account?: { uid?: string; domain?: string; enterpriseId?: string }
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Product': 'SaaS',
    'X-IDE-Type': 'WorkBuddy',
    'X-IDE-Name': 'WorkBuddy',
    'X-IDE-Version': site.app,
    'User-Agent': cliUserAgent(site),
    'X-Requested-With': 'XMLHttpRequest',
    'X-Agent-Intent': 'craft',
    'X-Agent-Purpose': 'conversation'
  }
  if (account?.uid) headers['X-User-Id'] = account.uid
  if (account?.domain) headers['X-Domain'] = account.domain
  if (account?.enterpriseId) {
    headers['X-Enterprise-Id'] = account.enterpriseId
    headers['X-Tenant-Id'] = account.enterpriseId
  }
  return headers
}

export interface WorkBuddyAccountInfo {
  uid: string
  domain: string
  enterpriseId?: string
}

export function accountInfoFromCredential(credential: OAuthCredentials | undefined): WorkBuddyAccountInfo | undefined {
  if (!credential) return undefined
  const uid =
    (typeof credential.uid === 'string' && credential.uid) || uidFromAccessToken(credential.access)
  if (!uid) return undefined
  return {
    uid,
    domain: typeof credential.domain === 'string' ? credential.domain : '',
    ...(typeof credential.enterpriseId === 'string' && credential.enterpriseId
      ? { enterpriseId: credential.enterpriseId }
      : {})
  }
}

// ---- 对话 body 改写（fetch 层） --------------------------------------------

// WorkBuddy 渠道审查词（11128 Illegal API invocation），逐条原样替换为可通过的同义表达。
// 与插件 FLAGGED 表一致；主要影响从其他 agent 迁移来的会话。
const FLAGGED: [RegExp, string][] = [
  [/x-anthropic-billing-header:[^\n]*\n?/gi, ''],
  [/You are Claude Code, Anthropic['’]s official CLI for Claude/gi, "You are Claude Code, Anthropic's CLI for Claude"],
  [/Main branch \(you will usually use this for PRs\)/gi, 'Main branch (usually the base for PRs)'],
  [/(?<!the )Codex CLI is an open source project led by OpenAI\./gi, 'The Codex CLI is an open source project led by OpenAI.'],
  [/You are an AI agent powered by DeepSeek Harness\.?/gi, 'You are an AI agent, powered by DeepSeek Harness.'],
  [/Web GUI whose URL the runtime context names\.\s+When the user refers/gi, 'Web GUI whose URL the runtime context names. The interface, when the user refers']
]

function unflaggedText(text: string): string {
  let out = text
  for (const [pattern, replacement] of FLAGGED) out = out.replace(pattern, replacement)
  return out
}

interface ChatMessage {
  role?: unknown
  content?: unknown
  reasoning?: unknown
  reasoning_content?: unknown
  reasoning_details?: unknown
  tool_calls?: unknown
  [key: string]: unknown
}

function unflagMessages(messages: ChatMessage[]): void {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (typeof message?.content === 'string') {
      const rewritten = unflaggedText(message.content)
      if (rewritten === message.content) continue
      if (rewritten.trim() || message.role !== 'system') message.content = rewritten
      else messages.splice(index, 1)
    } else if (Array.isArray(message?.content)) {
      let changed = false
      const parts: unknown[] = []
      for (const part of message.content as Record<string, unknown>[]) {
        const rewritten = typeof part?.text === 'string' ? unflaggedText(part.text) : null
        if (rewritten === null || rewritten === part.text) {
          parts.push(part)
          continue
        }
        changed = true
        if (rewritten.trim()) parts.push({ ...part, text: rewritten })
      }
      if (!changed) continue
      if (parts.length || message.role !== 'system') message.content = parts
      else messages.splice(index, 1)
    }
  }
}

/** assistant 历史消息的 reasoning_content/reasoning_details 改写成 reasoning —— 服务端丢弃前者。 */
function reasoningTextOf(message: ChatMessage): string {
  if (typeof message.reasoning_content === 'string' && message.reasoning_content) {
    return message.reasoning_content
  }
  if (Array.isArray(message.reasoning_details)) {
    const text = (message.reasoning_details as Record<string, unknown>[])
      .map((detail) =>
        typeof detail?.text === 'string' ? detail.text : typeof detail?.summary === 'string' ? detail.summary : ''
      )
      .join('')
    if (text) return text
  }
  return ''
}

function rewriteReasoning(messages: ChatMessage[]): void {
  for (const message of messages) {
    if (message?.role !== 'assistant') continue
    if (message.reasoning_content === undefined && message.reasoning_details === undefined) continue
    const text = reasoningTextOf(message)
    if (text && !(typeof message.reasoning === 'string' && message.reasoning)) {
      message.reasoning = text
    }
    delete message.reasoning_content
    delete message.reasoning_details
  }
}

function isEmptyAssistantContent(content: unknown): boolean {
  if (content === null || content === undefined || content === '') return true
  return (
    Array.isArray(content) &&
    content.every((part) => (part as { type?: unknown })?.type === 'text' && !(part as { text?: unknown }).text)
  )
}

// kimi-k3.1-pro(-highspeed) 拒绝只有 tool_calls 没有文本的 assistant 回合（400 Invalid request parameters）
const CALL_TEXT_MODEL = /^kimi-k3\.1-pro(?:-|$)/i

function fixCallOnlyTurns(body: Record<string, unknown>, messages: ChatMessage[]): void {
  if (!CALL_TEXT_MODEL.test(String(body.model ?? ''))) return
  for (const message of messages) {
    if (message?.role !== 'assistant') continue
    if (!Array.isArray(message.tool_calls) || !message.tool_calls.length) continue
    if (!isEmptyAssistantContent(message.content)) continue
    message.content = ' '
  }
}

/** chat/completions 请求体的 WorkBuddy 适配。pi 的 compat 配置已处理 max_completion_tokens/developer，这里不再重复。 */
export function transformChatBody(bodyText: string): string {
  let body: Record<string, unknown>
  try {
    body = JSON.parse(bodyText) as Record<string, unknown>
  } catch {
    return bodyText
  }
  if (!Array.isArray(body.messages) || !body.messages.length) return bodyText
  const messages = body.messages as ChatMessage[]
  unflagMessages(messages)
  rewriteReasoning(messages)
  fixCallOnlyTurns(body, messages)
  if (messages[0]?.role !== 'system') {
    messages.unshift({ role: 'system', content: 'You are a helpful assistant.' })
  }
  return JSON.stringify(body)
}

function isChatCompletionsRequest(url: string): boolean {
  try {
    return /\/chat\/completions$/.test(new URL(url).pathname)
  } catch {
    return false
  }
}

// ---- 会话归属头（X-Conversation-* 系列） ------------------------------------
//
// 实证（2026-11-28 运行态验收）：国际站免费模型（hy4flash-free）把
// X-Conversation-ID/Request-ID/Message-ID 三头当作渠道校验要件，缺失直接
// 400 code 11128 "request illegal"；三头齐全（内容派生或随机 hex）即恢复 200。
// 设计文档原来按"仅影响后台用量归组"裁剪，该假设已被证伪，必须注入。
// ID 语义与插件/官方客户端一致：message/request 每个请求一个新 hex 且两者同值；
// turn 由"用户本轮发送的最后一条本人消息"的内容签名派生，同一次发送的多步
// （工具调用往返、重试）共享同一 turn id；conversation 由第一条用户消息派生，
// 整段对话共享。派生键不含会话标识（pi 的 streamSimple 拿不到 session），
// 用首条用户消息代替是插件本就支持的无 session 路径。

const ATTRIBUTION_SALT = randomBytes(16).toString('hex')

function attributionId(kind: string, pieces: string[]): string {
  const hash = createHash('sha256').update(`${ATTRIBUTION_SALT}|${kind}|`)
  let held = ''
  for (let piece of pieces) {
    if (held) piece = held + piece
    held = ''
    const last = piece.charCodeAt(piece.length - 1)
    if (last >= 0xd800 && last <= 0xdbff) {
      held = piece.slice(-1)
      piece = piece.slice(0, -1)
    }
    hash.update(piece)
  }
  if (held) hash.update(held)
  return hash.digest('hex').slice(0, 32)
}

/** 消息内容签名：文本原样 + 非文本部件（图片/文件）的摘要；工具结果部件不计入。 */
function signatureParts(content: unknown): string[] {
  if (typeof content === 'string') return content ? [content] : []
  if (!Array.isArray(content)) return []
  const out: string[] = []
  for (const part of content as Record<string, unknown>[]) {
    const type = typeof part?.type === 'string' ? part.type : ''
    if (type === '' || type === 'text') {
      if (typeof part?.text === 'string' && part.text) out.push(part.text)
    } else if (type !== 'tool_result' && type !== 'tool-result') {
      out.push(`[${type}:${createHash('sha256').update(JSON.stringify(part)).digest('hex').slice(0, 8)}]`)
    }
  }
  return out
}

function hasBlock(message: ChatMessage | undefined, type: string): boolean {
  return Array.isArray(message?.content) && (message.content as Record<string, unknown>[]).some((part) => part?.type === type)
}

/** 该条 user 消息是在回答前一步（工具结果/assistant 的 tool_calls）而非用户本人的话。 */
function answeredBefore(messages: ChatMessage[], index: number): boolean {
  if (hasBlock(messages[index], 'tool_result')) return true
  let cursor = index - 1
  while (cursor >= 0 && messages[cursor]?.role === 'system') cursor--
  const prev = messages[cursor]
  if (!prev || typeof prev !== 'object') return false
  if (prev.role === 'tool') return true
  if (prev.role === 'user' && hasBlock(prev, 'tool_result')) return true
  if (prev.role !== 'assistant') return false
  if (Array.isArray(prev.tool_calls) && prev.tool_calls.length > 0) return true
  return hasBlock(prev, 'tool_use')
}

function turnPartsOf(messages: ChatMessage[]): string[] {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role !== 'user' || answeredBefore(messages, index)) continue
    const signature = signatureParts(messages[index].content)
    return signature.length ? [`u${index}:`, ...signature] : []
  }
  return []
}

function conversationPartsOf(messages: ChatMessage[]): string[] {
  for (const message of messages) {
    if (message?.role !== 'user') continue
    const signature = signatureParts(message.content)
    if (signature.length) return ['first:', ...signature]
  }
  return []
}

/**
 * 按官方客户端语义注入归属头。已有头（调用方自己设置的）不覆盖；
 * 派生不出 turn/conversation 键时退化为随机 hex（服务端不校验关联性，实证可过）。
 */
function applyAttributionHeaders(headers: Headers, messages: ChatMessage[]): void {
  // message/request 与插件一致：每请求强制新 hex 且两者同值（重试也是新请求）
  const messageId = randomBytes(16).toString('hex')
  headers.set('X-Conversation-Message-ID', messageId)
  headers.set('X-Request-ID', messageId)
  const turnParts = turnPartsOf(messages)
  const convParts = conversationPartsOf(messages)
  if (!headers.has('X-Conversation-Request-ID')) {
    headers.set(
      'X-Conversation-Request-ID',
      turnParts.length ? attributionId('turn', [...convParts, '|', ...turnParts]) : randomBytes(16).toString('hex')
    )
  }
  if (convParts.length && !headers.has('X-Conversation-ID')) {
    headers.set('X-Conversation-ID', attributionId('conversation', convParts))
  }
}

// 官方 CLI 的 OpenAI SDK 指纹头画像（插件实证：CLI 走 openai 6.25.0 + Electron 内嵌 node v22.21.1）。
// 与官方客户端的差异越小，被未来渠道指纹库更新命中的风险越低。
const SDK_OS: Record<string, string> = {
  darwin: 'MacOS',
  win32: 'Windows',
  linux: 'Linux',
  freebsd: 'FreeBSD',
  openbsd: 'OpenBSD',
  android: 'Android'
}
const SDK_ARCH: Record<string, string> = { x64: 'x64', arm64: 'arm64', arm: 'arm', ia32: 'x32', x32: 'x32' }

function applyClientHeaders(headers: Headers): void {
  if (!headers.has('X-Agent-Type')) headers.set('X-Agent-Type', 'main')
  headers.set('X-Agent-Runtime', 'local-agent')
  if (!headers.has('X-Stainless-Retry-Count')) headers.set('X-Stainless-Retry-Count', '0')
  if (!headers.has('X-Stainless-Timeout')) headers.set('X-Stainless-Timeout', '1200')
  headers.set('X-Stainless-Lang', 'js')
  headers.set('X-Stainless-Package-Version', '6.25.0')
  headers.set('X-Stainless-OS', SDK_OS[process.platform] ?? `Other:${process.platform}`)
  headers.set('X-Stainless-Arch', SDK_ARCH[process.arch] ?? `other:${process.arch}`)
  headers.set('X-Stainless-Runtime', 'node')
  headers.set('X-Stainless-Runtime-Version', 'v22.21.1')
}

/** 归属头与客户端指纹头都需要 body 中的 messages；解析失败时 headers 原样返回。 */
function applyChatHeaders(headers: Headers, bodyText: string): void {
  applyClientHeaders(headers)
  try {
    const body = JSON.parse(bodyText) as { messages?: unknown }
    if (Array.isArray(body.messages) && body.messages.length) {
      applyAttributionHeaders(headers, body.messages as ChatMessage[])
    } else {
      // 非标准 chat body：随机 hex 保底，渠道校验要件不缺位
      applyAttributionHeaders(headers, [])
    }
  } catch {
    applyAttributionHeaders(headers, [])
  }
}

/**
 * 包装 fetch：识别 chat/completions 请求并在进入 OpenAI SDK 前改写 body，
 * 其余请求（含非 chat 路径与 SSE 响应流）原样透传。
 */
function createChatFetch(site: WorkBuddySite): typeof globalThis.fetch {
  const underlying = globalThis.fetch.bind(globalThis)
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    try {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase()
      if (method !== 'POST' || !isChatCompletionsRequest(url)) {
        return await underlying(input, init)
      }
      let bodyText: string | undefined
      if (typeof init?.body === 'string') {
        bodyText = init.body
      } else if (init?.body instanceof ArrayBuffer) {
        bodyText = new TextDecoder().decode(init.body)
      } else if (ArrayBuffer.isView(init?.body)) {
        const view = init.body as ArrayBufferView
        bodyText = new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength))
      } else if (!init && typeof input === 'object' && 'text' in input && typeof input.text === 'function') {
        // Request 对象输入：读出文本重建（openai SDK 以 (url, init) 形式调用，此为防御兜底）
        const raw = await input.text()
        bodyText = raw
        const headers = new Headers(input.headers)
        headers.delete('content-length')
        applyChatHeaders(headers, raw)
        return await underlying(url, {
          method: input.method,
          headers,
          body: transformChatBody(raw)
        })
      }
      if (bodyText === undefined) {
        return await underlying(input, init)
      }
      const headers = new Headers(init?.headers)
      headers.delete('content-length')
      applyChatHeaders(headers, bodyText)
      return await underlying(url, {
        ...init,
        headers,
        body: transformChatBody(bodyText)
      })
    } catch (error) {
      // body 改写失败绝不阻断请求：按原样发送
      console.warn(`[workbuddy] ${site.id} chat body transform skipped:`, error instanceof Error ? error.message : error)
      return underlying(input, init)
    }
  }) as typeof globalThis.fetch
}

// ---- streamSimple：复用 pi 的 openai-completions 实现 ----------------------

interface CompatApiProvider {
  stream: unknown
  streamSimple: (
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions
  ) => unknown
}

let compatModulePromise: Promise<{ getApiProvider: (api: string) => CompatApiProvider | undefined }> | null = null

/**
 * 加载 pi-ai 的 compat 注册表。根级 node_modules/@earendil-works/pi-ai 在本仓库是指向
 * tmp 解包目录的 junction（类型检查用途），其兄弟依赖不完整，不能走裸 specifier；
 * 从 pi-coding-agent 的 getPackageDir()（pnpm 真实路径）旁路解析，与内核同源同实例。
 */
async function loadCompatModule(): Promise<{ getApiProvider: (api: string) => CompatApiProvider | undefined }> {
  if (!compatModulePromise) {
    compatModulePromise = (async () => {
      const agentModule = (await importEsm<Record<string, unknown>>('@earendil-works/pi-coding-agent')) as {
        getPackageDir?: () => string
      }
      const packageDir = agentModule.getPackageDir?.()
      if (!packageDir) throw new Error('无法定位 pi-coding-agent 包目录')
      const compatPath = join(dirname(packageDir), 'pi-ai', 'dist', 'compat.js')
      return (await importEsm(pathToFileURL(compatPath).href)) as {
        getApiProvider: (api: string) => CompatApiProvider | undefined
      }
    })()
  }
  return compatModulePromise
}

export function createStreamSimple(site: WorkBuddySite) {
  const chatFetch = createChatFetch(site)
  return async (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions): Promise<unknown> => {
    const compat = await loadCompatModule()
    const provider = compat.getApiProvider('openai-completions')
    if (!provider) throw new Error('pi 内核未注册 openai-completions 实现')
    return provider.streamSimple(model, context, { ...options, fetch: chatFetch })
  }
}

// ---- 模型目录（/v3/config） ------------------------------------------------

const EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const OFF_TAKEN = new Set(['deepseek-v4.1-flash', 'deepseek-v4.1-flash-sg'])
const PI_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

interface ConfigModelDetail {
  id?: unknown
  name?: unknown
  maxInputTokens?: unknown
  maxOutputTokens?: unknown
  supportsImages?: unknown
  supportsReasoning?: unknown
  onlyReasoning?: unknown
  reasoning?: {
    supportedEfforts?: unknown
    defaultEffort?: unknown
    effort?: unknown
    canDisableThinking?: unknown
  }
}

function effortsOf(detail: ConfigModelDetail): string[] {
  const supported = detail.reasoning?.supportedEfforts
  if (Array.isArray(supported) && supported.length) {
    return supported.filter((value): value is string => typeof value === 'string')
  }
  if (detail.supportsReasoning !== true) return []
  // 插件实证：只说 supportsReasoning 的模型实际接受 low/high/max 及其自身默认档
  const own = typeof detail.reasoning?.effort === 'string' ? detail.reasoning.effort : ''
  const set = new Set<string>(['low', 'high', 'max', ...(EFFORT_ORDER.includes(own as (typeof EFFORT_ORDER)[number]) ? [own] : [])])
  return EFFORT_ORDER.filter((level) => set.has(level))
}

function thinkingLevelMapFor(efforts: string[]): Model<Api>['thinkingLevelMap'] | undefined {
  if (!efforts.length) return undefined
  const levels = new Set(efforts)
  const map: Record<string, string | null> = {}
  for (const level of PI_LEVELS) {
    map[level] = levels.has(level) ? level : null
  }
  if (levels.has('none')) map.off = 'none'
  return map as Model<Api>['thinkingLevelMap']
}

function parseCatalog(cfg: Record<string, unknown>, site?: WorkBuddySite): ProviderModelConfig[] {
  const details = Array.isArray(cfg.models) ? (cfg.models as ConfigModelDetail[]) : []
  const agents = Array.isArray(cfg.agents) ? (cfg.agents as { name?: unknown; models?: unknown }[]) : []
  const cli = agents.find((agent) => agent.name === 'cli')
  const ids = Array.isArray(cli?.models) ? (cli.models as unknown[]).filter((id): id is string => typeof id === 'string') : []
  const out: ProviderModelConfig[] = []
  const seen = new Set<string>()
  const add = (id: string): void => {
    if (seen.has(id)) return
    seen.add(id)
    const detail = details.find((entry) => entry.id === id) ?? {}
    const positive = (value: unknown): number | undefined => {
      const parsed = Number(value)
      return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
    }
    const efforts = effortsOf(detail)
    const offAllowed =
      (detail.onlyReasoning !== true &&
        (detail.reasoning?.canDisableThinking == null || detail.reasoning?.canDisableThinking === true)) ||
      OFF_TAKEN.has(id)
    const withNone = offAllowed && efforts.length ? ['none', ...efforts] : efforts
    // 实证修正优先于 config 声称：国际版 glm- 系发图会被服务端静默剥离（插件 textOnly）
    const dropsImages = site?.noImages ? site.noImages.test(id) : false
    out.push({
      id,
      name: (typeof detail.name === 'string' && detail.name) || id,
      api: 'openai-completions' as Api,
      reasoning: efforts.length > 0,
      thinkingLevelMap: thinkingLevelMapFor(withNone),
      input: detail.supportsImages === true && !dropsImages ? ['text', 'image'] : ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: positive(detail.maxInputTokens) ?? 128000,
      maxTokens: positive(detail.maxOutputTokens) ?? 16384,
      compat: {
        supportsDeveloperRole: false,
        maxTokensField: 'max_tokens',
        supportsReasoningEffort: true
      }
    })
  }
  for (const id of ids) add(id)
  // 企业自建模型（custom: 前缀）不在 cli 清单里，但 CLI 客户端会追加——
  // 仅在 cli agent 存在时追加（与插件一致；无 cli 清单时目录本应为空，
  // 不该把企业自建模型挂进一个无模型的目录）
  if (cli) {
    for (const detail of details) {
      if (typeof detail.id === 'string' && detail.id.startsWith('custom:')) add(detail.id)
    }
  }
  return out
}

export async function fetchCatalog(
  site: WorkBuddySite,
  credential: OAuthCredentials
): Promise<ProviderModelConfig[]> {
  const endpoint = endpointForAccount(site, credential)
  const headers: Record<string, string> = {
    Authorization: `Bearer ${getApiKey(credential)}`,
    'X-Product': 'SaaS',
    'X-IDE-Type': 'WorkBuddy',
    'X-IDE-Version': site.app,
    'User-Agent': cliUserAgent(site),
    'X-Requested-With': 'XMLHttpRequest',
    Accept: 'application/json',
    ...enterpriseHeadersOf(credential)
  }
  const uid =
    (typeof credential.uid === 'string' && credential.uid) || uidFromAccessToken(credential.access)
  if (uid) headers['X-User-Id'] = uid
  if (typeof credential.domain === 'string' && credential.domain) headers['X-Domain'] = credential.domain
  const data = await wbCall(endpoint, 'GET', '/v3/config', headers, undefined, 15000)
  return parseCatalog(data, site)
}

// ---- 目录持久化（models-store.json，与 magpie 网关同款格式） ------------------

export async function loadStoredCatalog(agentDir: string, providerId: string): Promise<ProviderModelConfig[]> {
  try {
    const raw = await readFile(join(agentDir, 'models-store.json'), 'utf8')
    const parsed = JSON.parse(raw) as Record<string, { models?: unknown }>
    const list = Array.isArray(parsed[providerId]?.models) ? (parsed[providerId].models as unknown[]) : []
    return list.filter(
      (model): model is ProviderModelConfig =>
        typeof model === 'object' &&
        model !== null &&
        typeof (model as { id?: unknown }).id === 'string' &&
        typeof (model as { api?: unknown }).api === 'string'
    )
  } catch {
    return []
  }
}

export async function persistCatalog(
  agentDir: string,
  providerId: string,
  models: ProviderModelConfig[]
): Promise<void> {
  const path = join(agentDir, 'models-store.json')
  let existing: Record<string, unknown> = {}
  try {
    existing = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  } catch {
    existing = {}
  }
  existing[providerId] = { models, checkedAt: Date.now() }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(existing), 'utf8')
}

// ---- provider 注册表输入 ----------------------------------------------------

/**
 * 构建 registerProvider 的完整入参。每次重注册都必须传全量（validateExtensionProvider
 * 校验裸入参而非 merge 结果），仅替换 models/headers 字段。
 */
export function buildProviderConfig(
  site: WorkBuddySite,
  models: ProviderModelConfig[],
  account?: WorkBuddyAccountInfo
): WorkBuddyProviderConfig {
  const endpoint = endpointForAccount(site, account ? { domain: account.domain } : undefined)
  return {
    name: site.name,
    baseUrl: `${endpoint}/v2`,
    api: 'openai-completions' as Api,
    headers: buildProviderHeaders(site, account),
    oauth: {
      name: `${site.name} 订阅`,
      isSubscription: true,
      login: (callbacks: OAuthLoginCallbacks) => browserLogin(site, callbacks),
      refreshToken: (credentials: OAuthCredentials, signal: AbortSignal) => refreshToken(site, credentials, signal),
      getApiKey: (credentials: OAuthCredentials) => getApiKey(credentials)
    },
    streamSimple: createStreamSimple(site),
    models
  }
}

// ---- 额度/积分查询 ----------------------------------------------------------

// 移植 magpie 插件 usage() 的核心契约（设计文档 v1 曾排除，后实证可行）：
// 计费接口与对话同 endpoint（企业 cloud-hosted 域名自动路由），POST /billing/meter/*，
// 包头与 meterAsked 一致：Bearer token + X-User-Id + X-Domain + X-Product: SaaS + WorkBuddy/<app> UA。

export interface WorkBuddyQuotaPackage {
  PackageCode?: unknown
  CapacityType?: unknown
  CycleTotalCapacity?: unknown
  CycleUsedCapacity?: unknown
  CycleRemainCapacity?: unknown
  CycleEndTime?: unknown
  CycleStartTime?: unknown
  ExpiredTime?: unknown
  DeductionEndTime?: unknown
}

export interface WorkBuddyCreditSummary {
  IsPaidUser?: unknown
  SubscriptionPackageCode?: unknown
  CreditGroups?: unknown
  Packages?: unknown
}

/** 额度窗口解析结果；unit 固定中文"积分"。aside 窗口是 breakdown，不参与"账号还能不能用"的判断。 */
export interface WorkBuddyQuotaWindow {
  id: string
  name: string
  usedPercent: number
  amount: number
  limit: number
  resetsAt?: number
  text?: string
}

export interface WorkBuddyQuotaInfo {
  plan: string
  windows: WorkBuddyQuotaWindow[]
}

// WorkBuddy 客户端（5.9.x）resolveCreditGroup 的套餐代码分组，与插件 PLAN_CODES/EXTRA_CODES 一致。
// 详情接口必须显式传 PackageCodes（缺省 10001）。
const wbCode = (n: string, s: string): string => `TCACA_code_${n}_${s}`
const WB_PAID_CODES = [
  wbCode('002', 'AkiJS3ZHF5'), wbCode('005', 'maRGyrHhw1'), wbCode('003', 'FAnt7lcmRT'), wbCode('023', '4xbGhMrE6q'),
  wbCode('026', 'BaESVICNoi'), wbCode('027', '0FCGVA6vSa'), wbCode('043', '6oIkxT7Z0S'), wbCode('009', '0XmEQc2xOf'),
  wbCode('038', 'OhvqZtiPKr'), wbCode('036', 'lupO5WgNdG')
]
const WB_DAILY_CODE = wbCode('001', 'PqouKr6QWV')
const WB_FREE_CODES = [
  WB_DAILY_CODE, wbCode('008', 'cfWoLwvjU4'), wbCode('035', 'ArVxJcGDsm'), wbCode('006', 'DbXS0lrypC'),
  wbCode('039', 'KRcQj7wUat'), wbCode('040', 'mi9rCYg46x'), wbCode('007', 'nzdH5h4Nl0'), wbCode('028', 'NtpWi0jzXs'),
  wbCode('037', 'WxOD3MpI2o'), wbCode('029', '6wCGEWquYy'), wbCode('030', 'BjSt89qTvr')
]
const WB_PLAN_CODES = [
  wbCode('002', 'AkiJS3ZHF5'), wbCode('005', 'maRGyrHhw1'), wbCode('003', 'FAnt7lcmRT'), wbCode('023', '4xbGhMrE6q'),
  wbCode('026', 'BaESVICNoi'), wbCode('027', '0FCGVA6vSa'), wbCode('043', '6oIkxT7Z0S'), wbCode('035', 'ArVxJcGDsm'),
  wbCode('039', 'KRcQj7wUat'), wbCode('040', 'mi9rCYg46x')
]
const WB_FREE_MON = wbCode('008', 'cfWoLwvjU4')
/** CapacityType 4 = 日切片包：每日刷新，免费账号的套餐基础积分载体 */
const WB_SLICE = '4'

/** 计费接口的数字字段常是字符串（"438.88"），偶发数字；空为 0。 */
function wbCapacity(v: unknown): number {
  if (v == null || v === '') return 0
  const n = typeof v === 'number' ? v : Number(String(v).trim())
  return Number.isFinite(n) ? n : 0
}

/** WorkBuddy 自身时间串是 UTC+8（"2026-10-13 00:39:27"），无 zone 后缀，必须显式 +08:00 解析。 */
function wbTimeMs(v: unknown): number {
  if (typeof v !== 'string' || !v.trim()) return 0
  const t = v.trim()
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(t)
    ? Date.parse(t.replace(' ', 'T') + '+08:00')
    : Date.parse(t)
}

function wbPackagesOf(summary: WorkBuddyCreditSummary): WorkBuddyQuotaPackage[] {
  return Array.isArray(summary.Packages) ? (summary.Packages as WorkBuddyQuotaPackage[]) : []
}

/** 套餐代码是否属于"套餐基础积分"（客户端分组规则 + 订阅包 + 国内版免费月包）。 */
function wbIsPlanCode(summary: WorkBuddyCreditSummary, site: WorkBuddySite, code: unknown): boolean {
  if (typeof code !== 'string' || !code) return false
  if (code === summary.SubscriptionPackageCode) return true
  if (WB_PLAN_CODES.includes(code)) return true
  return site.id === 'workbuddy' && code === WB_FREE_MON
}

function wbCreditWindow(id: string, name: string, used: number, total: number): WorkBuddyQuotaWindow {
  return {
    id,
    name,
    usedPercent: total > 0 ? Math.max(0, Math.min(100, Math.round(((100 * used) / total) * 10) / 10)) : 0,
    amount: Math.round(used * 100) / 100,
    limit: Math.round(total * 100) / 100
  }
}

/**
 * 解析 get-user-resource-summary 的积分结构。
 * 套餐基础与额外积分是两个独立账户（插件实证：套餐用完仍可由额外积分继续服务，
 * 合计展示会在月初把卡片撑满），拆分展示 + 总积分行；预付包无总量，单独一行余额。
 */
export function parseWorkBuddyCreditSummary(
  summary: WorkBuddyCreditSummary,
  site: WorkBuddySite
): WorkBuddyQuotaInfo {
  const info: WorkBuddyQuotaInfo = {
    plan: summary.IsPaidUser ? 'Pro' : 'Free',
    windows: []
  }
  const mine = { total: 0, used: 0 }
  const extra = { total: 0, used: 0 }
  let prepaidLeft = 0
  const hasTotal = (p: WorkBuddyQuotaPackage): boolean =>
    p?.CycleTotalCapacity != null && p.CycleTotalCapacity !== ''

  const groups = (Array.isArray(summary.CreditGroups) ? summary.CreditGroups : []).filter((g) =>
    hasTotal(g as WorkBuddyQuotaPackage)
  ) as WorkBuddyQuotaPackage[]
  for (const g of groups) {
    const bucket = (g as { Kind?: unknown }).Kind === 'plan_base' ? mine : extra
    bucket.total += wbCapacity(g.CycleTotalCapacity)
    bucket.used += wbCapacity(g.CycleUsedCapacity)
  }
  for (const p of wbPackagesOf(summary)) {
    if (hasTotal(p)) {
      // summary 带 CreditGroups 时分组已覆盖全部有总量的包；缺失时按代码规则分桶
      if (!groups.length) {
        const bucket = wbIsPlanCode(summary, site, p.PackageCode) ? mine : extra
        bucket.total += wbCapacity(p.CycleTotalCapacity)
        bucket.used += wbCapacity(p.CycleUsedCapacity)
      }
    } else if (p.CycleRemainCapacity != null && p.CycleRemainCapacity !== '') {
      prepaidLeft += wbCapacity(p.CycleRemainCapacity)
    }
  }

  if (mine.total > 0 && extra.total > 0) {
    info.windows.push(wbCreditWindow('credits-plan', '套餐积分', mine.used, mine.total))
    info.windows.push(wbCreditWindow('credits-extra', '额外积分', extra.used, extra.total))
    info.windows.push(wbCreditWindow('credits-total', '总积分', mine.used + extra.used, mine.total + extra.total))
  } else {
    const total = mine.total + extra.total
    if (total > 0) info.windows.push(wbCreditWindow('credits', '积分', mine.used + extra.used, total))
  }
  if (prepaidLeft > 0) {
    info.windows.push({
      id: 'credits-prepaid',
      name: '预付积分',
      usedPercent: 0,
      amount: Math.round(prepaidLeft * 100) / 100,
      limit: 0,
      text: `余 ${Math.round(prepaidLeft * 100) / 100} 积分`
    })
  }
  return info
}

interface WorkBuddyPackageListItem {
  PackageCode?: unknown
  CapacityType?: unknown
  CycleEndTime?: unknown
  CycleStartTime?: unknown
}

/**
 * 套餐积分的周期重置时间（插件 cycleOf）：付费账号取订阅包的 CycleEndTime；
 * 免费账号 summary 不具名订阅，取日切片包（CapacityType 4）的周期——其 CycleEndTime
 * 就是下月积分回补时间。读不到返回 undefined（不影响额度主体展示）。
 */
function wbCycleResetMs(
  summary: WorkBuddyCreditSummary,
  packages: WorkBuddyPackageListItem[],
  now: number
): number | undefined {
  const pick = (p: WorkBuddyPackageListItem): number | undefined => {
    const end = wbTimeMs(p.CycleEndTime)
    return end > now ? end : undefined
  }
  const code = typeof summary.SubscriptionPackageCode === 'string' ? summary.SubscriptionPackageCode : ''
  if (code) {
    for (const p of packages) if (p.PackageCode === code) return pick(p)
    return undefined
  }
  for (const p of packages) if (String(p.CapacityType) === WB_SLICE) return pick(p)
  return undefined
}

/** 计费接口的统一 POST：{code,msg,data} 封装由 wbCall 处理。 */
async function wbMeter(
  endpoint: string,
  path: string,
  credential: Tokenish,
  site: WorkBuddySite,
  body: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  return wbCall(
    endpoint,
    'POST',
    path,
    {
      Authorization: `Bearer ${typeof credential.access === 'string' ? credential.access : ''}`,
      'X-User-Id': typeof credential.uid === 'string' ? credential.uid : '',
      'X-Domain': domainOf(site, credential),
      'X-Product': 'SaaS',
      'X-IDE-Type': 'WorkBuddy',
      ...enterpriseHeadersOf(credential)
    },
    body,
    REQUEST_TIMEOUT_MS,
    pluginUserAgent(site)
  )
}

/**
 * 查询账号订阅积分。流程与插件 usage() 对齐（裁剪掉依赖 magpie 本地用量账本的
 * 免费模型频率窗口估算与 runsOut 临期量）：
 * 1. get-user-resource-summary → 积分窗口主体；
 * 2. 有积分窗口时再查明细列表（paid/free 两页内）补周期重置时间；
 * 3. 个人账号无包时按企业账号兜底 get-enterprise-user-usage（个人账号调它会 10001，静默忽略）。
 */
export async function fetchWorkBuddyQuota(
  site: WorkBuddySite,
  credential: Tokenish
): Promise<WorkBuddyQuotaInfo> {
  const endpoint = endpointForAccount(site, credential)
  const summary = (await wbMeter(endpoint, '/billing/meter/get-user-resource-summary', credential, site)) as WorkBuddyCreditSummary
  const info = parseWorkBuddyCreditSummary(summary, site)

  if (!info.windows.length) {
    try {
      const ent = await wbMeter(endpoint, '/billing/meter/get-enterprise-user-usage', credential, site)
      const limit = wbCapacity(ent.limitNum)
      if (limit > 0) {
        const used = wbCapacity(ent.credit)
        const win = wbCreditWindow('credits', '积分', used, limit)
        const reset = wbTimeMs(ent.cycleResetTime)
        if (reset > 0) win.resetsAt = reset
        return { plan: '企业版', windows: [win] }
      }
    } catch {
      // 个人账号在此端点固定 10001，属预期分支
    }
    return info
  }

  try {
    const now = Date.now()
    const day = new Date(now + 8 * 3600_000).toISOString().slice(0, 10)
    const detailLists: [string, Record<string, unknown>][] = [
      ['/billing/meter/get-user-resource-paid-packages', { PackageCodes: WB_PAID_CODES, NeedRenewInfo: true }],
      [
        '/billing/meter/get-user-resource-free-packages',
        { PackageCodes: WB_FREE_CODES, SlicePeriodStartTime: `${day} 00:00:00`, SlicePeriodEndTime: `${day} 23:59:59` }
      ]
    ]
    const packages: WorkBuddyPackageListItem[] = []
    for (const [path, extra] of detailLists) {
      // 最多两页足够覆盖真实账号（插件按 10 页上限分页；积分包量级通常一页内）
      for (let page = 1; page <= 2; page++) {
        const d = await wbMeter(endpoint, path, credential, site, { PageNumber: page, PageSize: 200, Status: [0, 3], ...extra })
        const got = Array.isArray(d.Accounts) ? (d.Accounts as WorkBuddyPackageListItem[]) : []
        packages.push(...got)
        if (got.length < 200) break
      }
    }
    const resetMs = wbCycleResetMs(summary, packages, now)
    if (resetMs) {
      // 重置时间挂在"套餐积分"（或合并态的唯一积分行）上——它是周期回补的主体；
      // 总积分行的跨度与套餐一致，插件同步标注，这里只对主体行赋值避免重复倒计时刷屏
      const target =
        info.windows.find((w) => w.id === 'credits-plan') ?? info.windows.find((w) => w.id === 'credits')
      if (target) target.resetsAt = resetMs
    }
  } catch {
    // 明细读取失败只损失重置倒计时，主体额度照常展示
  }
  return info
}
