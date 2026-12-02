/**
 * Browser-use 感知内核的输出契约。
 * 序列化注入脚本（domSerializer.ts）在页面内执行，返回 DomSnapshot；
 * 结构与契约见 docs/agent/browser-use-impl-contract.md 与
 * docs/agent/browser-use-design.md。
 */

/** 交互性判定来源，与提取器的 interactiveness() 分类一一对应。 */
export type SerializerInteractiveKind =
  | 'tag'
  | 'role'
  | 'contenteditable'
  | 'tabindex'
  | 'onclick'

/**
 * 元素从顶层文档到其所在位置的嵌套链：每一跳是一个同源 iframe 或一个 shadow host。
 * 重定位解析方式（与 buildXpath 生成规则互逆）：
 * - 顶层文档中按 hops[0].xpath 求值，命中 iframe 元素或 shadow host 元素；
 * - iframe 跳：进入其 contentDocument 继续求值下一跳；
 * - shadow 跳：进入 host 的 shadowRoot 继续求值下一跳；
 * - 全部跳消化完后，在末端上下文中求值元素自身的 xpath 字段。
 * frameX/frameY 为该跳（iframe）在顶层视口中的坐标（仅 iframe 跳有意义），
 * 用于动作层的坐标换算核对。
 */
export interface SerializerScopeHop {
  type: 'iframe' | 'shadow'
  /** 在父上下文中求值的 xpath（相对父上下文根）。 */
  xpath: string
  /** iframe 跳：该 frame 元素相对顶层视口的偏移；shadow 跳为 0。 */
  frameX: number
  frameY: number
}

/** 一个被编号的可交互元素的元数据（elements 数组下标即序号）。 */
export interface SerializedElement {
  /** 序号，与 llmText 中 [N] 对应，也是动作工具 browser_click/type 的定位参数。 */
  index: number
  tag: string
  /** 交互性来源分类。 */
  kind: SerializerInteractiveKind
  /** 中心点 x，顶层视口 CSS 坐标系（含 iframe 偏移累加）。 */
  x: number
  /** 中心点 y，顶层视口 CSS 坐标系。 */
  y: number
  width: number
  height: number
  /** 中心点是否落在顶层视口内（判定用户当前可见性）。 */
  inViewport: boolean
  /** 元素在末端上下文（顶层文档 / shadowRoot / iframe contentDocument）内的 xpath。 */
  xpath: string
  /** 顶层文档到元素所在位置的 iframe/shadow 嵌套链，顶层元素为空数组。 */
  scopePath: SerializerScopeHop[]
  /** 不进入 llmText 的辅助语义（不计 token 预算），供审批叙事使用。 */
  ariaLabel?: string
  href?: string
  /** 元素可见文本（截断 40 字符，不入 llmText）：决定性动作词表分类的事实输入。 */
  text?: string
}

export interface SerializerStats {
  nodesVisited: number
  interactiveCount: number
  /** 索引中落在当前页带之外的交互元素数（只输出一行摘要，无正文）。 */
  outOfBandInteractiveCount: number
  llmTextChars: number
  approxTokens: number
  /** 节点数触及 MAX_NODES 上限被截断。 */
  truncated: boolean
  /** 首遍提取超过字符阈值、已切换为按视口分页模式。 */
  paginated: boolean
  /** 分页后单页文本仍超阈值（高密度页面，交由上层决定继续翻页/裁剪）。 */
  overThreshold: boolean
  /** 页面内遍历耗时（不含注入/传输），性能回归观测用。 */
  elapsedMs: number
}

/** PDF 页面在 DOM 快照中的替代信息：正文不在 DOM，需走 browser_read_pdf。 */
export interface PdfSnapshotInfo {
  numPages: number
  title: string
  hasTextLayer: boolean
  /** PDF 已确认但字节获取/解析失败时的原因。 */
  error?: string
}

/**
 * 序列化快照。snapshotId 为预留字段：序列化器本身纯函数、无状态，
 * 代际编号由 BrowserUseService 在每次快照/动作重索引时分配后填入。
 */
export interface DomSnapshot {
  url: string
  title: string
  /** 预留：快照代际编号，由 BrowserUseService 分配。 */
  snapshotId?: number
  /** 当前页码（1 起）。未分页时恒为 1。 */
  page: number
  /** 总页数（按视口高分屏）。未分页时恒为 1。 */
  totalPages: number
  viewport: { width: number; height: number; scrollY: number; docHeight: number }
  stats: SerializerStats
  /** 供 LLM 消费的缩进文本树，格式与既有基线兼容：[N]<tag ...> 标记可交互元素。 */
  llmText: string
  /** 序号 → 元素元数据，供动作层定位；数组下标即 index。 */
  elements: SerializedElement[]
  /** PDF 页面专用：存在时表示当前页面是 PDF，正文需调用 browser_read_pdf。 */
  pdf?: PdfSnapshotInfo
}

/** 注入脚本接受的选项。 */
export interface SerializerOptions {
  /** 请求的分页页码（1 起）；仅在总量超阈值触发分页后生效，否则忽略。 */
  page?: number
}
