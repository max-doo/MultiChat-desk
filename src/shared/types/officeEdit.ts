/**
 * officeedit:* IPC 契约类型（.docx 编辑会话）。
 *
 * 契约依据 docs/workbench/workbench-office-editing-impl-plan.md 第 6 节：
 * - open = parse + 特征探测一次完成，editable=false 时编辑 tab 不出现；
 * - save 提交渲染层块模型（引擎无关 JSON），引擎级保真组装在主进程 worker 完成；
 * - 返回结构统一 { success, data?, error? }（本文件只描述 data 形状）。
 *
 * 渲染层与主进程之间只传可 structuredClone 的纯 JSON；
 * 引擎对象（Block/Run/ParsedDoc 含 Map 与 internal）不跨进程。
 */

/** 一个可编辑段落块的渲染层终态：runs 与 format 都是引擎形状的纯 JSON 副本。 */
export interface OfficeEditedBlock {
  /** 打开时分配的稳定块 id（渲染层节点元数据键），新建块为 null */
  blockId: string | null
  /** 原块 patch 锚点；新建块为 null；同一锚点多次出现 = 拆分孪生（worker 按序消费） */
  docxIndex: number | null
  type: 'paragraph' | 'heading' | 'listItem'
  level?: number
  outlineOnly?: boolean
  styleId?: string
  list?: { kind: 'bullet' | 'ordered'; numId: string; ilvl: number }
  /** ParaFormat 纯 JSON（显示字段 verbatim 回传，签名比较时被归一化逻辑忽略） */
  format?: Record<string, unknown>
  /** 原段落 <w:pPr> 原文；verbatim 回传，格式不同时由 worker mergePPrFormat 合并 */
  rawPPr?: string
  bookmarks?: string[]
  hiddenBookmarks?: string[]
  commentStarts?: string[]
  commentEnds?: string[]
  /** 原块级 sdt 包裹（非 group），verbatim 回传重建 */
  sdtShell?: Record<string, unknown>
  /** Run 形状纯 JSON；rawRPr verbatim 回传，原子字段（域/修订/图像等）可编辑段落本就不存在 */
  runs: Array<Record<string, unknown>>
}

/** 文档流的一个位置：原样锚点（锁定/未编辑块）或可编辑块的终态 */
export type OfficeSequenceEntry =
  | { anchor: number }
  | { edited: OfficeEditedBlock }

/** save 通道输入 */
export interface OfficeEditSaveInput {
  workspaceRoot: string
  sessionId: string
  /** 渲染层文档流终态（按序）：锁定块以 anchor 出现，可编辑块以 edited 出现（含新建/拆分/合并产物）。
   *  打开时存在而序列中缺失的原块锚点 = 删除。 */
  sequence: OfficeSequenceEntry[]
  /** 冲突裁决后的强制写盘 */
  force?: boolean
}

export type OfficeBlockKind =
  | 'paragraph'
  | 'heading'
  | 'listItem'
  | 'table'
  | 'image'
  | 'passthrough'
  | 'lockedParagraph'
  | 'invisibleMarker'

/** 打开时下发给渲染层的块视图（全部纯 JSON） */
export interface OfficeBlockView {
  blockId: string
  docxIndex: number | null
  kind: OfficeBlockKind
  editable: boolean
  /** 锁定原因（仅锁定时存在）：'table' | 'image' | 'passthrough' | 'revisions' | 'fields' | 'atoms' | 'contentControl' */
  lockReason?: string
  // —— 文本块数据（paragraph/heading/listItem/lockedParagraph）——
  type?: 'paragraph' | 'heading' | 'listItem'
  level?: number
  outlineOnly?: boolean
  styleId?: string
  list?: { kind: 'bullet' | 'ordered'; numId: string; ilvl: number }
  format?: Record<string, unknown>
  rawPPr?: string
  bookmarks?: string[]
  hiddenBookmarks?: string[]
  commentStarts?: string[]
  commentEnds?: string[]
  sdtShell?: Record<string, unknown>
  runs?: Array<Record<string, unknown>>
  // —— 锁定块展示数据 ——
  label?: string
  previewText?: string
  imageDataUrl?: string
  imageWidthPx?: number
  imageHeightPx?: number
  imageAlign?: 'left' | 'center' | 'right'
  decorative?: boolean
  ruleColorHex?: string
  /** 表格展示模型（TableModel 纯 JSON，渲染层只读使用，不参与保存往返） */
  table?: unknown
  /** 有序/无序列表项的显示标记文本（引擎 computeListMarkers 结果），按块序对齐 */
  listMarker?: string | null
}

export interface OfficeLockStats {
  tables: number
  images: number
  passthrough: number
  revisionParagraphs: number
  fieldParagraphs: number
  atomParagraphs: number
  contentControlParagraphs: number
}

export function totalLockedBlocks(stats: OfficeLockStats): number {
  return (
    stats.tables +
    stats.images +
    stats.passthrough +
    stats.revisionParagraphs +
    stats.fieldParagraphs +
    stats.atomParagraphs +
    stats.contentControlParagraphs
  )
}

/** 编辑页内一行克制提示所需信息；totalLockedBlocks=0 时不显示任何提示 */
export interface OfficeEditModel {
  blocks: OfficeBlockView[]
  lockStats: OfficeLockStats
  /** 文件打开时的磁盘指纹，用于渲染层展示 */
  mtime: number
  size: number
}

export interface OfficeEditOpenResult {
  editable: boolean
  /** editable=false 的原因：'protected' | 'parse-error' | 'altchunk' | 'oversized' | 'structure-mismatch' */
  reason?: string
  lockStats?: OfficeLockStats
  sessionId?: string
  model?: OfficeEditModel
  /** 达到会话上限时自动关闭了哪个文件（提示用） */
  evictedPath?: string
}

export interface OfficeEditSaveReport {
  verified: boolean
  backupPath?: string
  mtime?: number
  size?: number
}

export interface OfficeEditConflictInfo {
  diskMtime: number
  diskSize: number
  sessionMtime: number
}

export type OfficeEditSaveResult =
  | { status: 'saved'; report: OfficeEditSaveReport }
  | { status: 'skipped-identical' }
  | { status: 'conflict'; conflict: OfficeEditConflictInfo }
  | { status: 'verify-failed'; detail: string }
  | { status: 'session-lost' }