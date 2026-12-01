/**
 * 决定性动作词表：识别 click/type 目标元素的不可逆后果语义。
 *
 * 设计依据：权限模型的「域名×动作类型」粒度过粗——在 zhihu.com 点「关注」
 * 和点「发布」都是 click，风险天差地别。真正的风险维度是动作语义，而动作执行前
 * 序列化快照里的元素文本是确定性事实，可以在权限拦截点零成本分类（对照 OpenAI
 * Operator 用第二个模型做意图审查，词表是确定性等价物：可单测、零 token 消耗）。
 *
 * 命中后果的动作豁免域名授权记忆与 bypass 直通：即使用户对该域名点过
 * 「总是允许」，「发布」「付款」类动作仍逐次确认。这是安全性与审批疲劳的
 * 取舍点（用户拍板）：确认必须稀少，但不可逆动作必须每次经人眼。
 *
 * 收录原则：
 * - 只收不可逆或对外产生后果的动作；关注/点赞/收藏等弱后果社交动作不拦（审批疲劳）。
 * - 英文短词按单词边界匹配（防 payment 误命中 pay），多词短语按字面包含匹配；
 *   中文按子串匹配（CJK 无词边界概念）。
 * - 倾向复合词提高精度：buy/sell/send 裸词误报面太大，要求带后果修饰
 *   （buy now / send message / confirm order）。
 */

export type ConsequentialCategory = 'payment' | 'publish' | 'destructive' | 'authorization' | 'financial'

export interface ConsequentialMatch {
  category: ConsequentialCategory
  matched: string
  label: string
}

interface VocabEntry {
  category: ConsequentialCategory
  label: string
  /** 中文子串与英文多词短语（统一小写比较）。 */
  terms: readonly string[]
  /** 需要英文单词边界匹配的短词条目（防止 payment 误命中 pay）。 */
  wordBoundaryTerms?: readonly string[]
}

const VOCAB: readonly VocabEntry[] = [
  {
    category: 'payment',
    label: '支付/订单',
    terms: [
      '支付', '付款', '确认订单', '提交订单', '立即购买', '立即抢购', '去结算', '结算', '转账', '汇款', '充值', '提现',
      'pay now', 'checkout', 'place order', 'confirm order', 'buy now', 'purchase', 'transfer money', 'send money', 'withdraw', 'top up'
    ],
    wordBoundaryTerms: ['pay']
  },
  {
    category: 'publish',
    label: '发布/外发',
    terms: [
      '发布', '发表', '发帖', '发推', '推文', '发送邮件', '发邮件', '寄出', '提交申请', '提交审核',
      'publish', 'post now', 'tweet', 'send email', 'send message', 'submit application', 'submit review'
    ]
  },
  {
    category: 'destructive',
    label: '删除/销毁',
    terms: [
      '删除', '删帖', '注销', '清空购物车', '永久删除', '彻底删除', '解除绑定', '解绑',
      'delete', 'remove permanently', 'deactivate', 'delete account', 'unbind', 'destroy'
    ]
  },
  {
    category: 'authorization',
    label: '授权/共享',
    terms: [
      '授权', '允许访问', '同意授权', '分享屏幕', '共享屏幕',
      'authorize', 'grant access', 'allow access', 'share screen', 'share location'
    ]
  },
  {
    category: 'financial',
    label: '交易/理财',
    terms: [
      '买入', '卖出', '确认买入', '确认卖出', '立即买入', '立即卖出',
      'buy shares', 'sell shares', 'buy stock', 'sell stock', 'place trade', 'confirm trade'
    ]
  }
]

/** 英文单词边界匹配。 */
function matchesWordBoundary(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp('\\b' + escaped + '\\b', 'i').test(text)
}

/**
 * 在给定文本（元素可见文本 + aria-label 的拼接）中识别决定性动作。
 * 返回首个命中；无命中返回 null。
 */
export function detectConsequentialAction(text: string | undefined | null): ConsequentialMatch | null {
  if (!text) return null
  const normalized = text.trim().toLowerCase()
  if (!normalized) return null
  for (const entry of VOCAB) {
    for (const term of entry.terms) {
      if (normalized.includes(term.toLowerCase())) {
        return { category: entry.category, matched: term, label: entry.label }
      }
    }
    if (entry.wordBoundaryTerms) {
      for (const term of entry.wordBoundaryTerms) {
        if (matchesWordBoundary(normalized, term.toLowerCase())) {
          return { category: entry.category, matched: term, label: entry.label }
        }
      }
    }
  }
  return null
}
