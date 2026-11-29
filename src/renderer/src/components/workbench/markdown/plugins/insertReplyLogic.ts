/**
 * AI 插入回复暂存链 —— 纯逻辑层（无编辑器/React 依赖，headless 可测）。
 *
 * 移植自 Lexical 版 MarkdownSyncPlugin 的 INSERT_REPLY / CONFIRM_INSERT /
 * CANCEL_INSERT 三命令链与 workbench:insert-reply / workbench:frontmatter-changed
 * 双事件桥（原版行 705-950）。内核无关部分集中于此：
 * - pendingInsert 容器 JSON 构建（irParse → irBlocksToBnJson → 包装 children +
 *   pendingBar 收尾）；
 * - 暂存态不进写盘的接缝：filterPendingInsertBlocks 是 snapshotDoc 枚举过滤的
 *   唯一实现（装配层快照链经此过滤后，diff/assemble 两侧天然一致——对齐原版
 *   markdownSourceMap 三处 $isPendingInsertNode 枚举过滤的合并形态）；
 * - frontmatter 暂存/采纳 upsert 决策（upsertConversationFrontmatter + 冲突语义）；
 * - frontmatter-changed 事件的对齐计算（envelope 更新 + lastSyncedContent 重建）。
 *
 * 原版语义偏差报备（逐条）：
 * D1 原版 prepareHtmlTablesForLexical 是 Lexical HTML 表格导入的预处理；新内核
 *    irParse 直接产出 htmlTable IR，该预处理无对应物（语义已内含）。
 * D2 原版锚点偏移是 Lexical PointType 坐标（text/element 混合语义）；新内核为
 *    PM 块内相对偏移（textblock 内最常用路径精确，原子/复杂块退化为块级落点）。
 * D3 原版插入后 pending.selectEnd() 把光标强制移到容器末尾；新内核同样置末但
 *    经 Selection.near 降级（空容器/纯原子内容时落容器边缘，headless 不做强约束）。
 */
import type { IrBlock } from '../core/irTypes'
import { parseMarkdownToIr } from '../core/irParse'
import { generateBnBlockId, irBlocksToBnJson, type BnJsonBlock } from '../core/irBlockNote'
import { parseMarkdownWithFrontmatter } from '../core/envelope'
import { upsertConversationFrontmatter } from '../../../../../../shared/utils/conversationFrontmatter'

// —————————————————————————————— 事件契约 ——————————————————————————————

/** window 事件：AI 插入回复（detail 见 InsertReplyEventDetail） */
export const INSERT_REPLY_EVENT = 'workbench:insert-reply'
/** window 事件：frontmatter 面板编辑（detail.frontmatter 为新 frontmatter 文本或 null） */
export const FRONTMATTER_CHANGED_EVENT = 'workbench:frontmatter-changed'

export interface InsertReplyEventDetail {
  replyMd?: string
  conversationUrl?: string
  platform?: string
  /** pane 路由键：多文件面板并存时只有发起 pane 的编辑器应答；缺省（旧调用方）视为广播 */
  paneId?: string
}

export interface FrontmatterChangedEventDetail {
  frontmatter?: string | null
  /** pane 路由键，语义同 InsertReplyEventDetail.paneId */
  paneId?: string
}

// —————————————————————————————— pendingInsert 容器 JSON 构建 ——————————————————————————————

/** markdown 回复 → pendingInsert 容器 JSON；空回复/无块时返回 null（对齐原版 !nodes.length 不插入） */
export function buildPendingInsertJson(replyMd: string): BnJsonBlock | null {
  const md = (replyMd ?? '').trim()
  if (!md) return null
  const parseResult = parseMarkdownToIr(md)
  if (parseResult.blocks.length === 0) return null
  const conversion = irBlocksToBnJson(parseResult.blocks)
  return {
    type: 'pendingInsert',
    props: {},
    id: generateBnBlockId(),
    children: [...conversion.jsonBlocks, { type: 'pendingBar', props: {}, id: generateBnBlockId() }]
  } as unknown as BnJsonBlock
}

// —————————————————————————————— 暂存态不进写盘：枚举过滤接缝 ——————————————————————————————

/**
 * 顶层枚举过滤：剔除 pendingInsert 容器（pendingBar 嵌套在内，天然不在顶层）。
 * 这是「暂存态不进写盘」的唯一接缝——对齐原版 markdownSourceMap 三处过滤的合并形态：
 * - buildWorkbenchSourceState 顶层枚举过滤（绑定建立）
 * - assembleIncrementalMarkdown 顶层快照过滤（写盘枚举）
 * - dirty 收集的 top-level 判定豁免（暂存内编辑不产生 dirty）
 * 新版 diff/assemble 共用同一份 snapshotDoc 输出，在快照出口过滤一次即两侧一致：
 * 暂存块既不进 assemble 枚举（不写盘），也不进 diff 比对（容器内编辑不标 dirty、
 * 但 flush 照旧组装——内容来自过滤后的枚举，等价原版语义）。
 */
export function filterPendingInsertBlocks<T extends { type?: string }>(blocks: readonly T[]): T[] {
  if (!blocks.some((block) => block.type === 'pendingInsert')) return blocks.slice()
  return blocks.filter((block) => block.type !== 'pendingInsert')
}

// —————————————————————————————— 容器操作纯逻辑（PM 结构无关部分） ——————————————————————————————

/** BN 文档 JSON 级：收集全部顶层 pendingInsert 容器 id（单条 pending 约束的清理对象） */
export function collectPendingInsertIds(blocks: readonly { type?: string; id?: string }[]): string[] {
  return blocks.filter((block) => block.type === 'pendingInsert').map((block) => String(block.id ?? ''))
}

/**
 * 采纳解包的 children 判定：容器 children 中哪些提升到顶层。
 * 纯逻辑出口（PM 层经 descendants 执行同语义）：排除 pendingBar，保序。
 */
export function adoptableChildren<T extends { type?: string }>(children: readonly T[]): T[] {
  return children.filter((child) => child.type !== 'pendingBar')
}

// —————————————————————————————— frontmatter 暂存 upsert ——————————————————————————————

/** insert-reply 事件的 frontmatter 暂存决策结果 */
export interface PendingFrontmatterDecision {
  /** 暂存的 frontmatter 文本；undefined = 无变化不写入（对齐原版 pendingFrontmatterRef 语义） */
  pending: string | null | undefined
  /** 命中冲突时应展示的用户提示（wbStore error 语义）；无冲突为 null */
  conflictError: string | null
}

/**
 * 对照原版行 900-918 的 upsert 决策逐字移植：
 * - 普通笔记已有同名属性（conflict）→ 保用户值 + 提示未自动关联；暂存清空；
 * - upsert 后与 base 相同 → undefined（采纳时不写）；
 * - 否则暂存 upsert 结果。
 */
export function decidePendingFrontmatter(
  baseFrontmatter: string | null,
  detail: Pick<InsertReplyEventDetail, 'conversationUrl' | 'platform'>
): PendingFrontmatterDecision {
  const base = baseFrontmatter ?? ''
  const upserted = upsertConversationFrontmatter(base, {
    url: detail.conversationUrl,
    platform: detail.platform
  })
  if (upserted.conflict.length) {
    return {
      pending: undefined,
      conflictError: '当前文档已有来源属性，已保留原值，未自动关联本次来源'
    }
  }
  return {
    pending: upserted.content !== base ? upserted.content : undefined,
    conflictError: null
  }
}

// —————————————————————————————— frontmatter-changed 事件对齐 ——————————————————————————————

/**
 * frontmatter-changed 事件的对齐计算（对照原版行 920-940 逐字移植）：
 * - envelope.frontmatter 更新（不回灌编辑器——envelope 只在拼装时读取）；
 * - lastSyncedContent 重建 = bom + 新 frontmatter + 原 markdownBody（保 BOM），
 *   避免下一次 activeFileContent 比对把面板编辑误判成「外部改动」整篇重载。
 */
export function computeFrontmatterAlignment(
  lastSyncedContent: string,
  newFrontmatter: string | null
): { frontmatter: string | null; syncedContent: string } {
  const parsed = parseMarkdownWithFrontmatter(lastSyncedContent)
  return {
    frontmatter: newFrontmatter,
    syncedContent: parsed.bom + (newFrontmatter || '') + parsed.markdownBody
  }
}

// —————————————————————————————— 锚点 ——————————————————————————————

/** 选区锚点记录（对齐原版 lastAnchorRef：块身份 + 块内偏移；type 在新内核统一为文本坐标） */
export interface InsertAnchor {
  /** BN 块原生 id（编辑器内定位用） */
  blockId: string
  /** 块内相对偏移（内容区起点起算；原子/无内容块退化为 0） */
  relOffset: number
}

/** FacadeSelection（anchor/focus BlockCursor）→ 锚点记录输入的最小形态（插件层适配负责转换） */
export interface AnchorSource {
  blockId: string
  relOffset: number
}

/** 锚点追踪更新规则：非 null 才覆盖（对齐原版 RangeSelection 才更新的语义——非文本选区保留旧锚） */
export function nextAnchor(current: InsertAnchor | null, update: AnchorSource | null): InsertAnchor | null {
  return update ?? current
}

// —————————————————————————————— 类型守卫/辅助 ——————————————————————————————

/** IR 块数组是否有实质内容（空回复防御） */
export function hasInsertableBlocks(blocks: readonly IrBlock[]): boolean {
  return blocks.length > 0
}
