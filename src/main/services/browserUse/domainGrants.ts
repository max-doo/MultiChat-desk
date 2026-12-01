/**
 * Browser-use 域名授权存储。
 *
 * 三级授权（契约第四节）：
 * - allow-session：本次应用运行期内放行（内存，不落盘）
 * - allow-always：永久放行（electron-store `browseruse_domain_grants`）
 * - deny：会话内拒绝（内存，不落盘——用户的"拒绝"是一次性表态，
 *   持久化拒绝会让用户在不知情的情况下被持续拒绝，与安全记忆的设计初衷相反）
 *
 * 授权粒度为 eTLD+1（简单实现，无 psl 依赖；常见二级公共后缀内置清单）。
 * 敏感类目（支付/银行/邮箱/社交发布）强制逐次确认：任何命中站点的写入类
 * 动作都必须弹审批，allow-session/allow-always 对该域名不产生记忆。
 * 敏感匹配按主机后缀（mail.qq.com 敏感不等于 qq.com 全站敏感），
 * 授权存储按 eTLD+1，两套键互不混淆。
 */

/** 常见二级公共后缀（中国主流 + 国际主流），简单实现不求完备：
 * 未识别的后缀按最后两段计算 eTLD+1，误并风险低于误拆。 */
const SECOND_LEVEL_SUFFIXES = new Set([
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn', 'mil.cn',
  'com.tw', 'org.tw', 'com.hk', 'org.hk', 'com.mo',
  'co.jp', 'or.jp', 'ne.jp', 'ac.jp', 'go.jp',
  'co.kr', 'or.kr', 'ne.kr', 'ac.kr',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk',
  'com.au', 'org.au', 'net.au', 'gov.au', 'edu.au',
  'com.sg', 'org.sg', 'net.sg', 'gov.sg', 'edu.sg',
  'com.my', 'com.br', 'com.mx', 'com.ar', 'com.tr', 'com.sa',
  'co.in', 'co.nz', 'co.za', 'co.id', 'co.th', 'co.il'
])

/** 提取 eTLD+1；无法解析时返回小写原 host。 */
export function extractEtldPlusOne(host: string): string {
  const normalized = host.trim().toLowerCase().replace(/\.$/, '')
  if (!normalized) return normalized
  // IPv4 / IPv6 字面量不做域名切片
  if (/^\d+\.\d+\.\d+\.\d+$/.test(normalized) || normalized.includes(':')) return normalized
  const labels = normalized.split('.').filter(Boolean)
  if (labels.length <= 2) return normalized
  const lastTwo = labels.slice(-2).join('.')
  if (SECOND_LEVEL_SUFFIXES.has(lastTwo)) {
    return labels.slice(-3).join('.')
  }
  return lastTwo
}

/** 从 URL 提取授权键（eTLD+1）；URL 非法时返回空串。 */
export function domainKeyOfUrl(url: string): string {
  try {
    return extractEtldPlusOne(new URL(url).hostname)
  } catch {
    return ''
  }
}

export type DomainGrantLevel = 'allow-session' | 'allow-always' | 'deny'

export interface DomainGrantRecord {
  domain: string
  level: 'allow-always'
  createdAt: number
}

export interface DomainGrantStore {
  get(key: string): DomainGrantRecord | undefined
  set(key: string, value: unknown): void
}

const GRANTS_STORE_KEY = 'browseruse_domain_grants'

/**
 * 敏感类目清单：命中后写入类动作强制逐次确认。
 * 键为主机后缀匹配（`host === entry || host.endsWith('.' + entry)`）。
 * 支付/银行/邮箱/社交发布四类，中文主流与国际主流各十余条。
 */
const SENSITIVE_HOST_SUFFIXES: ReadonlyArray<{ host: string; category: string }> = [
  { host: 'alipay.com', category: '支付' },
  { host: 'pay.weixin.qq.com', category: '支付' },
  { host: 'tenpay.com', category: '支付' },
  { host: 'paypal.com', category: '支付' },
  { host: 'unionpay.com', category: '支付' },
  { host: '95516.com', category: '支付' },
  { host: 'stripe.com', category: '支付' },
  { host: 'pay.google.com', category: '支付' },
  { host: 'squareup.com', category: '支付' },
  { host: 'venmo.com', category: '支付' },
  { host: 'pay.jd.com', category: '支付' },
  { host: 'icbc.com.cn', category: '银行' },
  { host: 'ccb.com', category: '银行' },
  { host: 'abcchina.com', category: '银行' },
  { host: 'boc.cn', category: '银行' },
  { host: 'cmbchina.com', category: '银行' },
  { host: 'bankcomm.com', category: '银行' },
  { host: 'spdb.com.cn', category: '银行' },
  { host: 'cib.com.cn', category: '银行' },
  { host: 'citicbank.com', category: '银行' },
  { host: 'cebbank.com', category: '银行' },
  { host: 'hxb.com.cn', category: '银行' },
  { host: 'chase.com', category: '银行' },
  { host: 'bankofamerica.com', category: '银行' },
  { host: 'citi.com', category: '银行' },
  { host: 'citibank.com', category: '银行' },
  { host: 'wellsfargo.com', category: '银行' },
  { host: 'hsbc.com', category: '银行' },
  { host: 'capitalone.com', category: '银行' },
  { host: 'usbank.com', category: '银行' },
  { host: 'barclays.com', category: '银行' },
  { host: 'mail.qq.com', category: '邮箱' },
  { host: 'exmail.qq.com', category: '邮箱' },
  { host: 'mail.163.com', category: '邮箱' },
  { host: 'mail.126.com', category: '邮箱' },
  { host: 'mail.sina.com.cn', category: '邮箱' },
  { host: 'mail.sohu.com', category: '邮箱' },
  { host: 'mail.aliyun.com', category: '邮箱' },
  { host: 'mail.google.com', category: '邮箱' },
  { host: 'gmail.com', category: '邮箱' },
  { host: 'outlook.live.com', category: '邮箱' },
  { host: 'outlook.com', category: '邮箱' },
  { host: 'mail.yahoo.com', category: '邮箱' },
  { host: 'mail.aol.com', category: '邮箱' },
  { host: 'proton.me', category: '邮箱' },
  { host: 'mail.zoho.com', category: '邮箱' },
  { host: 'weibo.com', category: '社交发布' },
  { host: 'zhihu.com', category: '社交发布' },
  { host: 'xiaohongshu.com', category: '社交发布' },
  { host: 'douyin.com', category: '社交发布' },
  { host: 'bilibili.com', category: '社交发布' },
  { host: 'tieba.baidu.com', category: '社交发布' },
  { host: 'mp.weixin.qq.com', category: '社交发布' },
  { host: 'x.com', category: '社交发布' },
  { host: 'twitter.com', category: '社交发布' },
  { host: 'facebook.com', category: '社交发布' },
  { host: 'instagram.com', category: '社交发布' },
  { host: 'threads.net', category: '社交发布' },
  { host: 'linkedin.com', category: '社交发布' },
  { host: 'reddit.com', category: '社交发布' },
  { host: 'tumblr.com', category: '社交发布' },
  { host: 'mastodon.social', category: '社交发布' }
]

/** 命中敏感类目时返回类目名（支付/银行/邮箱/社交发布），否则 null。 */
export function sensitiveCategoryOfHost(host: string): string | null {
  const normalized = host.trim().toLowerCase().replace(/\.$/, '')
  if (!normalized) return null
  for (const entry of SENSITIVE_HOST_SUFFIXES) {
    if (normalized === entry.host || normalized.endsWith('.' + entry.host)) {
      return entry.category
    }
  }
  return null
}

export interface DomainGrantDecision {
  /** eTLD+1 授权键；URL 无法解析时为空串。 */
  key: string
  sensitiveCategory: string | null
  /** 现有授权；敏感域名下忽略 allow-session/allow-always（强制逐次确认）。 */
  level: DomainGrantLevel | null
}

/**
 * 域名授权注册表。persistStore 为 electron-store 实例（透传 get/set），
 * session 态与 deny 态只在内存存活，应用重启自动失效。
 */
export class DomainGrantRegistry {
  private sessionAllows = new Map<string, true>()
  private sessionDenies = new Map<string, true>()
  private persisted: Record<string, DomainGrantRecord>

  constructor(private readonly persistStore: DomainGrantStore) {
    const raw = persistStore.get(GRANTS_STORE_KEY)
    this.persisted =
      raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as unknown as Record<string, DomainGrantRecord>)
        : {}
  }

  /** 查询一个 URL 的授权状态。 */
  public decide(url: string): DomainGrantDecision {
    let host = ''
    try {
      host = new URL(url).hostname
    } catch {
      return { key: '', sensitiveCategory: null, level: null }
    }
    const key = extractEtldPlusOne(host)
    const sensitiveCategory = sensitiveCategoryOfHost(host)
    if (sensitiveCategory) {
      return { key, sensitiveCategory, level: this.sessionDenies.get(key) ? 'deny' : null }
    }
    if (this.sessionDenies.get(key)) {
      return { key, sensitiveCategory, level: 'deny' }
    }
    if (this.persisted[key]?.level === 'allow-always') {
      return { key, sensitiveCategory, level: 'allow-always' }
    }
    if (this.sessionAllows.get(key)) {
      return { key, sensitiveCategory, level: 'allow-session' }
    }
    return { key, sensitiveCategory, level: null }
  }

  /**
   * 记录用户审批结果。敏感类目域名的放行一律不落记忆（强制逐次确认）。
   * - 'allow' → allow-session（内存）
   * - 'always' → allow-always（electron-store）
   * - 'deny' → 会话内存拒绝
   */
  public record(url: string, decision: 'allow' | 'always' | 'deny'): void {
    const verdict = this.decide(url)
    if (!verdict.key) return
    if (decision === 'deny') {
      this.sessionDenies.set(verdict.key, true)
      return
    }
    if (verdict.sensitiveCategory) return
    this.sessionDenies.delete(verdict.key)
    if (decision === 'always') {
      this.persisted[verdict.key] = {
        domain: verdict.key,
        level: 'allow-always',
        createdAt: Date.now()
      }
      this.persistStore.set(GRANTS_STORE_KEY, this.persisted)
    } else {
      this.sessionAllows.set(verdict.key, true)
    }
  }

  /** 调试用：当前授权快照。 */
  public snapshot(): {
    persisted: Record<string, DomainGrantRecord>
    sessionAllows: string[]
    sessionDenies: string[]
  } {
    return {
      persisted: { ...this.persisted },
      sessionAllows: [...this.sessionAllows.keys()],
      sessionDenies: [...this.sessionDenies.keys()]
    }
  }
}
