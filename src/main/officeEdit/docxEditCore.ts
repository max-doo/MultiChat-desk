/**
 * docx 编辑保真核心：特征探测 / 锁定分类 / 签名比较 / SaveBlock 组装 / 保存验证链。
 * 全部纯函数，不依赖 electron/node 运行时对象，供 office engine worker 与回归脚本共用。
 *
 * 权威参考：上游 GenOffice apps/docs/src/renderer/editor/convert.ts（ProseMirror 版），
 * 本文件按本项目渲染层契约（Lexical、无修订裁决 UI、无表格内编辑）裁剪适配：
 * - 不实现 accept/reject（pPrChange 等修订记录永远 verbatim 随 rawPPr 存活）；
 * - 可编辑段落不含任何 run 级原子构造（域/修订/图像/公式…），打开时已整块锁定，
 *   因此 run 序列化只需处理纯文本+超链接+常规格式；
 * - 块操作契约（改写/删除/拆分/合并）与上游 pmDocToSavePlan 的锚点消费语义一致：
 *   锚点首次出现 = 改写消费（applyRawPPr 合并 rawPPr），再次同锚 = 拆分孪生
 *   （剥离书签/批注端点/修订记录/sdtShell.group）。
 */
import type {
  OfficeBlockView,
  OfficeEditedBlock,
  OfficeLockStats
} from '../../shared/types/officeEdit'

// 引擎类型只作结构形状引用；运行实例通过结构化克隆在主进程内传递
interface AnyBlock {
  id: string
  type: string
  docxIndex: number | null
  originalXml: string | null
  hidden?: boolean
  invisibleMarker?: boolean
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
  runs?: Array<Record<string, unknown>>
  label?: string
  previewText?: string
  imageDataUrl?: string
  imageWidthPx?: number
  imageHeightPx?: number
  imageAlign?: 'left' | 'center' | 'right'
  decorative?: boolean
  ruleColorHex?: string
  table?: unknown
  permEditable?: boolean
  sdtShell?: { group?: number } | null
  sdtShells?: unknown[]
  inlineContentControls?: unknown[]
  textboxes?: unknown[]
  strayRuns?: unknown[]
  ruleOverlays?: unknown[]
  fieldDisplay?: unknown
  formulaDisplay?: unknown
  chartDisplay?: unknown
  diagramDisplay?: unknown
  blockRevision?: unknown
  [key: string]: unknown
}

// ---------------------------------------------------------------------------
// 锁定探测（段落粒度）
// ---------------------------------------------------------------------------

/** run 级修订字段：任一出线则所在段落整块锁定（重建会丢失/扁平化修订包裹） */
const RUN_REVISION_KEYS = ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange'] as const
/** run 级域字段：重建链不承诺原样回放（spike 未覆盖），整块锁定 */
const RUN_FIELD_KEYS = [
  'refField',
  'refInstr',
  'instrField',
  'zoteroFieldId',
  'zoteroFieldPart',
  'fldBeginXml',
  'fldBookmarkText',
  'fldDirty',
  'fldLock',
  'sdtCheckboxXml',
  'linkBegin',
  'linkEnd',
  'xeTerm',
  'taInstr',
  'taRuns',
  'tcInstr',
  'rangeMark'
] as const
/** run 级非文本原子：编辑器无法往返的 inline 构造，整块锁定（宁锁勿坏） */
const RUN_ATOM_KEYS = ['math', 'sym', 'ruby', 'eqLayout', 'noteRef', 'image'] as const

/** \f 分页 / \v 分栏 /  换行清除符：编辑器无对应节点，整块锁定 */
// eslint-disable-next-line no-control-regex
const BREAK_LOCK_RE = /[\f\v]/

function runHasKeys(run: Record<string, unknown>, keys: readonly string[]): boolean {
  for (const key of keys) {
    if (run[key] !== undefined) return true
  }
  return false
}

export type ParagraphLockReason = 'revisions' | 'fields' | 'atoms' | 'contentControl' | null

/** 段落级锁定判定：返回 null 表示可编辑。 */
export function paragraphLockReason(block: AnyBlock): ParagraphLockReason {
  const runs = Array.isArray(block.runs) ? block.runs : []
  for (const run of runs) {
    if (runHasKeys(run, RUN_REVISION_KEYS)) return 'revisions'
  }
  for (const run of runs) {
    if (runHasKeys(run, RUN_FIELD_KEYS)) return 'fields'
  }
  for (const run of runs) {
    if (runHasKeys(run, RUN_ATOM_KEYS)) return 'atoms'
    if (typeof run.text === 'string' && BREAK_LOCK_RE.test(run.text)) return 'atoms'
  }
  // run 级内容控件字节只在 originalXml 里，重建即丢——整块锁定
  if (Array.isArray(block.inlineContentControls) && block.inlineContentControls.length > 0) {
    return 'contentControl'
  }
  // 多层级 sdt 包裹上游按 group 语义重建，v1 未接线——锁定（单层 sdtShell 可编辑）
  if (Array.isArray(block.sdtShells) && block.sdtShells.length > 1) return 'contentControl'
  // 块级修订包裹（w:ins/w:del 包整段）：重建即扁平化——锁定
  if (block.blockRevision) return 'revisions'
  // 段落附着的显示型构造（文本框/绘图/图表/公式/域结果/悬浮线）在重建中不可往返
  if (
    (Array.isArray(block.textboxes) && block.textboxes.length > 0) ||
    (Array.isArray(block.strayRuns) && block.strayRuns.length > 0) ||
    (Array.isArray(block.ruleOverlays) && block.ruleOverlays.length > 0) ||
    block.fieldDisplay ||
    block.formulaDisplay ||
    block.chartDisplay ||
    block.diagramDisplay
  ) {
    return 'atoms'
  }
  return null
}

// ---------------------------------------------------------------------------
// 特征探测：blocks → 渲染层块视图 + 锁定统计
// ---------------------------------------------------------------------------

export interface AnalyzeResult {
  blocks: OfficeBlockView[]
  lockStats: OfficeLockStats
  /** 文档正文是否完全无文本块（整个文档不可编辑，退化为全锁定展示） */
  hasEditableText: boolean
}

/**
 * 块序列 → 渲染层视图模型。
 * listMarkers 由调用方（worker）用引擎 computeListMarkers 预先计算，
 * 按 visible 块序对齐传入（仅 listItem 有值）。
 */
export function analyzeBlocks(
  blocks: AnyBlock[],
  listMarkers: Array<string | null>
): AnalyzeResult {
  const stats: OfficeLockStats = {
    tables: 0,
    images: 0,
    passthrough: 0,
    revisionParagraphs: 0,
    fieldParagraphs: 0,
    atomParagraphs: 0,
    contentControlParagraphs: 0
  }
  const views: OfficeBlockView[] = []
  let visibleOrdinal = 0
  let hasEditableText = false

  for (const block of blocks) {
    if (block.hidden) continue
    const ordinal = visibleOrdinal
    visibleOrdinal += 1

    const base: Pick<OfficeBlockView, 'blockId' | 'docxIndex'> = {
      blockId: block.id ?? `b${ordinal}`,
      docxIndex: block.docxIndex ?? null
    }

    if (block.invisibleMarker) {
      views.push({ ...base, kind: 'invisibleMarker', editable: false })
      continue
    }

    if (block.type === 'table' || block.type === 'image' || block.type === 'passthrough') {
      if (block.type === 'table') stats.tables += 1
      else if (block.type === 'image') stats.images += 1
      else stats.passthrough += 1
      views.push({
        ...base,
        kind: block.type,
        editable: false,
        lockReason: block.type,
        label: block.label,
        previewText: block.previewText,
        imageDataUrl: block.imageDataUrl,
        imageWidthPx: block.imageWidthPx,
        imageHeightPx: block.imageHeightPx,
        imageAlign: block.imageAlign,
        decorative: block.decorative,
        ruleColorHex: block.ruleColorHex,
        table: block.table
      })
      continue
    }

    const type = block.type as 'paragraph' | 'heading' | 'listItem'
    const lockReason = paragraphLockReason(block)
    const textData = {
      type,
      level: block.level,
      outlineOnly: block.outlineOnly,
      styleId: block.styleId,
      list: block.list,
      format: block.format,
      rawPPr: block.rawPPr,
      bookmarks: block.bookmarks,
      hiddenBookmarks: block.hiddenBookmarks,
      commentStarts: block.commentStarts,
      commentEnds: block.commentEnds,
      runs: block.runs ?? []
    }

    if (lockReason) {
      if (lockReason === 'revisions') stats.revisionParagraphs += 1
      else if (lockReason === 'fields') stats.fieldParagraphs += 1
      else if (lockReason === 'atoms') stats.atomParagraphs += 1
      else stats.contentControlParagraphs += 1
      views.push({
        ...base,
        kind: 'lockedParagraph',
        editable: false,
        lockReason,
        ...textData,
        listMarker: block.list ? listMarkers[ordinal] ?? null : null
      })
      continue
    }

    hasEditableText = true
    const editableView: OfficeBlockView = {
      ...base,
      kind: type,
      editable: true,
      ...textData,
      listMarker: block.list ? listMarkers[ordinal] ?? null : null
    }
    if (block.sdtShell) {
      editableView.sdtShell = jsonClone(block.sdtShell) as Record<string, unknown>
    }
    views.push(editableView)
  }

  return { blocks: views, lockStats: stats, hasEditableText }
}

function jsonClone<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}
// ---------------------------------------------------------------------------
// run 级签名（移植上游 convert.ts mergeRuns/normalizedRuns，适配纯 JSON 形状）
// ---------------------------------------------------------------------------

type R = Record<string, unknown>

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const bool = (v: unknown): boolean => v === true

/** 上游 atomic 判定：可编辑段落理论上不含这些字段，但合并时仍按上游保留防御 */
function runIsAtomic(run: R | undefined): boolean {
  if (!run) return false
  return (
    run.noteRef !== undefined ||
    run.xeTerm !== undefined ||
    run.instrField !== undefined ||
    run.sdtCheckboxXml !== undefined ||
    run.math !== undefined ||
    run.sym !== undefined ||
    run.ruby !== undefined ||
    run.eqLayout !== undefined ||
    run.image !== undefined
  )
}

export function mergeRuns(runs: R[]): R[] {
  const merged: R[] = []
  for (const run of runs) {
    const prev = merged[merged.length - 1]
    const atomic = runIsAtomic(run) || runIsAtomic(prev)
    // 零文本 run（编辑器的格式哨兵占位未输入任何字符时残留）无内容贡献，
    // 丢弃避免生成空 <w:r> 噪声；'\n'/'\t' 是 br/tab 占位文本非空不受影响
    if (!atomic && String(run.text ?? '') === '') continue
    if (prev && !atomic && runStyleKey(prev) === runStyleKey(run)) {
      prev.text = String(prev.text ?? '') + String(run.text ?? '')
    } else {
      merged.push({ ...run })
    }
  }
  return merged
}

function revisionKey(run: R): string | null {
  const ins = run.ins as R | undefined
  const del = run.del as R | undefined
  if (!ins && !del) return null
  const pick = (r: R | undefined) => [
    str(r?.author),
    str(r?.date),
    str(r?.dateUtc),
    str(r?.id),
    r?.move ?? null
  ]
  return JSON.stringify([...pick(ins), ...pick(del)])
}

/** 上游 charFormatKey 原样移植：字体对话框字段集合 */
function charFormatKey(run: R): unknown[] {
  const underline = bool(run.underline)
  return [
    num(run.charSpacingTwips),
    num(run.charScalePct),
    num(run.kernHalfPoints),
    num(run.positionHalfPoints),
    run.caps ?? null,
    run.dstrike ?? null,
    run.vanishOwn ?? null,
    run.snapToGridOwn ?? null,
    run.bdrOwn === undefined ? null : JSON.stringify(run.bdrOwn),
    run.textShadow === undefined ? null : JSON.stringify(run.textShadow),
    run.fxOwn === undefined ? null : JSON.stringify(run.fxOwn),
    num(run.fitTextTwips),
    run.eaLayout === undefined ? null : JSON.stringify(run.eaLayout),
    run.lang === undefined ? null : JSON.stringify(run.lang),
    run.noProof ?? null,
    underline ? str(run.underlineStyle) ?? 'single' : null,
    underline ? str(run.underlineColor) ?? 'auto' : null,
    run.em ?? null,
    run.otf === undefined ? null : JSON.stringify(run.otf)
  ]
}

function linkKeyPart(link: unknown, key: string): unknown {
  if (!link || typeof link !== 'object') return null
  return (link as R)[key] ?? null
}

function runStyleKey(run: R): string {
  return JSON.stringify([
    str(run.rawRPr),
    str(run.styleId),
    bool(run.bold),
    bool(run.italic),
    bool(run.underline),
    bool(run.strike),
    str(run.color),
    num(run.sizeHalfPoints),
    str(run.font),
    str(run.fontAscii),
    str(run.eastAsiaFont),
    str(run.highlight),
    str(run.shading),
    ...charFormatKey(run),
    run.textOutline ? JSON.stringify(run.textOutline) : null,
    run.vertAlign ?? null,
    linkKeyPart(run.link, 'href'),
    linkKeyPart(run.link, 'rId'),
    linkKeyPart(run.link, 'anchor'),
    linkKeyPart(run.link, 'history'),
    linkKeyPart(run.link, 'targetFrame'),
    linkKeyPart(run.link, 'docLocation'),
    Array.isArray(run.commentIds) ? (run.commentIds as string[]).join(' ') : null,
    revisionKey(run),
    run.noteRef ? JSON.stringify(run.noteRef) : null,
    run.xeTerm ?? null,
    run.xeSwitches ?? null,
    run.taInstr ?? null,
    run.taRuns ? JSON.stringify(run.taRuns) : null,
    run.tcInstr ?? null,
    run.linkBegin ?? null,
    run.linkEnd ?? null,
    run.rangeMark ? JSON.stringify(run.rangeMark) : null,
    run.refField ?? null,
    run.refInstr ?? null,
    run.instrField ?? null,
    run.fldBeginXml ?? null,
    run.fldBookmarkText ?? null,
    run.fldDirty ?? null,
    run.fldLock ?? null,
    run.sdtCheckboxXml ?? null,
    run.math ? JSON.stringify(run.math) : null,
    run.sym ? JSON.stringify(run.sym) : null,
    run.ruby ? JSON.stringify(run.ruby) : null,
    run.eqLayout ?? null
  ])
}

function normalizedRuns(runs: R[]): unknown[] {
  return mergeRuns(runs).map((r) => [
    String(r.text ?? ''),
    str(r.rawRPr),
    str(r.styleId),
    bool(r.bold),
    bool(r.italic),
    bool(r.underline),
    bool(r.strike),
    str(r.color),
    num(r.sizeHalfPoints),
    str(r.font),
    str(r.fontAscii),
    str(r.eastAsiaFont),
    str(r.highlight),
    ...charFormatKey(r),
    r.vertAlign ?? null,
    linkKeyPart(r.link, 'href'),
    Array.isArray(r.commentIds) ? (r.commentIds as string[]).join(' ') : null,
    revisionKey(r),
    r.noteRef ? JSON.stringify(r.noteRef) : null,
    r.xeTerm ?? null,
    r.xeSwitches ?? null,
    r.taInstr ?? null,
    r.taRuns ? JSON.stringify(r.taRuns) : null,
    r.tcInstr ?? null,
    r.linkBegin ?? null,
    r.linkEnd ?? null,
    r.rangeMark ? JSON.stringify(r.rangeMark) : null,
    r.refField ?? null,
    r.refInstr ?? null,
    r.instrField ?? null,
    r.zoteroFieldPart ?? null,
    r.fldBeginXml ?? null,
    r.fldBookmarkText ?? null,
    r.fldDirty ?? null,
    r.fldLock ?? null,
    r.sdtCheckboxXml ?? null,
    r.math ? JSON.stringify(r.math) : null,
    r.sym ? JSON.stringify(r.sym) : null,
    r.ruby ? JSON.stringify(r.ruby) : null,
    r.eqLayout ?? null,
    r.image ? JSON.stringify(r.image) : null
  ])
}

// ---------------------------------------------------------------------------
// 段落格式签名（移植上游 normalizedFormat/indentSame）
// ---------------------------------------------------------------------------

/** same indent twips in two paragraph formats (an explicit 0 differs from unset, as emitted) */
function indentSame(a: R | undefined, b: R | undefined): boolean {
  const norm = (v: unknown) => (typeof v === 'number' ? Math.round(v) : null)
  return (
    norm(a?.indentLeft) === norm(b?.indentLeft) &&
    norm(a?.indentRight) === norm(b?.indentRight) &&
    norm(a?.indentFirstLine) === norm(b?.indentFirstLine)
  )
}

function normalizedFormatFields(format: R): unknown[] {
  const dci = format.directCharIndents as R | undefined
  return [
    format.align ?? null,
    format.lineSpacing ?? null,
    format.lineRule ?? null,
    format.lineRawTwips ?? null,
    format.bidi ?? false,
    format.indentLeft ?? null,
    format.indentRight ?? null,
    format.indentFirstLine ?? null,
    dci?.firstLine ?? null,
    format.spaceBefore ?? null,
    format.spaceAfter ?? null,
    format.pageBreakBefore ?? false,
    format.keepNext ?? null,
    format.keepLines ?? null,
    format.widowControl ?? null,
    format.suppressLineNumbers ?? null,
    format.contextualSpacing ?? null,
    format.suppressAutoHyphens ?? null,
    format.mirrorIndents ?? null,
    format.adjustRightInd ?? null,
    format.collapsed ?? null,
    format.snapToGrid ?? null,
    format.shadingFill ?? null,
    format.shadingPattern ? JSON.stringify(format.shadingPattern) : null,
    format.borders ?? null,
    format.borderLines ? JSON.stringify(format.borderLines) : null,
    format.tabStops ? JSON.stringify(format.tabStops) : null,
    format.dropCap ? JSON.stringify(format.dropCap) : null,
    format.autoSpace ?? null,
    format.wordWrap ?? null,
    format.overflowPunct ?? null,
    format.overflowPunctDirect ?? null,
    format.wordWrapDirect ?? null,
    format.kinsoku ?? null,
    format.topLinePunct ?? null,
    format.textAlignment ?? null,
    format.autoSpaceDE ?? null,
    format.autoSpaceDN ?? null,
    format.emptyRunSizeHalfPoints ?? null
  ]
}

const EMPTY_FORMAT_SIGNATURE = JSON.stringify(normalizedFormatFields({}))

function normalizedFormat(format: R | undefined): unknown {
  if (!format) return null
  const fields = normalizedFormatFields(format)
  return JSON.stringify(fields) === EMPTY_FORMAT_SIGNATURE ? null : fields
}

function blockSigShape(source: {
  type: string
  level?: number
  styleId?: string
  list?: { kind: string; numId: string; ilvl: number }
  format?: R
  bookmarks?: string[]
  hiddenBookmarks?: string[]
  commentStarts?: string[]
  commentEnds?: string[]
  runs?: R[]
  sdtShell?: unknown
}): string {
  return JSON.stringify({
    type: source.type,
    level: source.level ?? null,
    styleId: source.styleId ?? null,
    list: source.list ? [source.list.kind, source.list.numId, source.list.ilvl] : null,
    format: normalizedFormat(source.format as R | undefined),
    bookmarks: source.bookmarks ?? null,
    hiddenBookmarks: source.hiddenBookmarks ?? null,
    commentStarts: source.commentStarts ?? null,
    commentEnds: source.commentEnds ?? null,
    runs: normalizedRuns((source.runs ?? []) as R[]),
    sdtShell: source.sdtShell ? JSON.stringify(source.sdtShell) : null
  })
}

/** 打开时原块的签名（若重新生成为 generated 应得的形状） */
export function signatureOfOriginalBlock(block: AnyBlock): string {
  return blockSigShape({
    type: block.type,
    level: block.level,
    styleId: block.styleId,
    list: block.list,
    format: block.format as R | undefined,
    bookmarks: block.bookmarks,
    hiddenBookmarks: block.hiddenBookmarks,
    commentStarts: block.commentStarts,
    commentEnds: block.commentEnds,
    runs: (block.runs ?? []) as R[],
    sdtShell: block.sdtShell
  })
}

/** 渲染层终态块的签名 */
export function signatureOfEditedBlock(block: OfficeEditedBlock): string {
  return blockSigShape({
    type: block.type,
    level: block.level,
    styleId: block.styleId,
    list: block.list,
    format: block.format,
    bookmarks: block.bookmarks,
    hiddenBookmarks: block.hiddenBookmarks,
    commentStarts: block.commentStarts,
    commentEnds: block.commentEnds,
    runs: block.runs,
    sdtShell: block.sdtShell
  })
}

// ---------------------------------------------------------------------------
// SaveBlock 组装（移植上游 pmDocToSavePlan 的锚点消费语义，适配本项目序列契约）
// ---------------------------------------------------------------------------

import { mergePPrFormat } from '@genoffice/docx-engine'
import type { OfficeEditSaveInput } from '../../shared/types/officeEdit'

export interface AssembledSave {
  /** 完整 SaveBlock 序列（引擎 patch.ts 形状），可直接提交 saveDocx */
  saveBlocks: Array<Record<string, unknown>>
  warnings: string[]
  stats: { original: number; generated: number; deleted: number; reinserted: number }
}

/**
 * rawPPr 复用 / 合并（上游 applyRawPPr 裁剪版）：
 * 本项目无修订裁决 UI，删除所有 strip 分支——修订记录随 rawPPr verbatim 存活。
 */
function applyRawPPrLite(
  generated: Record<string, unknown>,
  original: AnyBlock,
  mergePPr: (rawPPr: string, format: unknown, originalFormat?: unknown) => string
): void {
  const structureSame =
    original.type === generated.type &&
    (original.level ?? null) === ((generated.level as number | undefined) ?? null) &&
    (original.styleId ?? null) === ((generated.styleId as string | undefined) ?? null) &&
    JSON.stringify(original.list ?? null) === JSON.stringify(generated.list ?? null)
  const genFormat = generated.format as R | undefined
  const origFormat = original.format as R | undefined
  if (original.rawPPr === undefined) {
    if (
      !(origFormat?.charIndents as object | undefined) ||
      !structureSame ||
      generated.type !== 'paragraph' ||
      indentSame(origFormat, genFormat)
    ) {
      return
    }
    generated.rawPPr = mergePPr('', genFormat, origFormat)
    return
  }
  if (!structureSame) return
  const formatSame =
    JSON.stringify(normalizedFormat(origFormat)) === JSON.stringify(normalizedFormat(genFormat))
  generated.rawPPr = formatSame
    ? original.rawPPr
    : mergePPr(original.rawPPr, genFormat, origFormat)
}

/** OfficeEditedBlock → 引擎 GeneratedBlock 形状（纯 JSON，键名天然一致）。
 *  runs 全字段 verbatim 透传：上游编辑器同样把完整 Run 对象交给 generate——
 *  themeRFonts/themeColor/cs 等是 mergeRPrModel 判断"等于主题解析值即未触碰"的依据，
 *  剥除反而会把主题引用物化成字面量；display-only 字段（effective/shadingDisplay 等）
 *  不参与模型重建，verbatim 无害。 */
function editedToGenerated(edited: OfficeEditedBlock): Record<string, unknown> {
  const generated: Record<string, unknown> = {
    type: edited.type,
    runs: edited.runs.map((run) => ({ ...run }))
  }
  if (edited.level !== undefined) generated.level = edited.level
  if (edited.outlineOnly) generated.outlineOnly = true
  if (edited.styleId !== undefined) generated.styleId = edited.styleId
  if (edited.list !== undefined) generated.list = edited.list
  if (edited.format !== undefined) generated.format = edited.format
  if (edited.bookmarks?.length) generated.bookmarks = edited.bookmarks
  if (edited.hiddenBookmarks?.length) generated.hiddenBookmarks = edited.hiddenBookmarks
  if (edited.commentStarts?.length) generated.commentStarts = edited.commentStarts
  if (edited.commentEnds?.length) generated.commentEnds = edited.commentEnds
  if (edited.sdtShell !== undefined) generated.sdtShell = edited.sdtShell
  return generated
}

/**
 * 渲染层序列 → 完整 SaveBlock[]。
 * 契约（impl-plan 4.2）：
 * - 签名一致 → original 锚点（含"改了又改回"自然退化）；
 * - 签名不同且锚点未消费 → generated + applyRawPPrLite（改写）；
 * - 同锚点再次出现 → 拆分孪生：剥书签/隐藏书签/修订记录/sdtShell（不复制 w:sdt id），
 *   批注端点只在首个写出的块上保留；
 * - 序列缺失的可见原锚点 → 删除；但锁定块/不可见标记的锚点被重新插回（宁滥勿缺），
 *   因为这些块在编辑器里不可删除，缺失只可能是渲染层 bug——重新插回比静默丢内容安全。
 */
export function assembleSaveBlocks(
  originalBlocks: AnyBlock[],
  input: OfficeEditSaveInput,
  mergePPr?: (rawPPr: string, format: unknown, originalFormat?: unknown) => string
): AssembledSave {
  const merge = mergePPr ?? ((rawPPr, format, originalFormat) => mergePPrFormat(rawPPr, format as never, originalFormat as never))
  const warnings: string[] = []
  const originalByIndex = new Map<number, AnyBlock>()
  for (const block of originalBlocks) {
    if (!block.hidden && block.docxIndex !== null && !originalByIndex.has(block.docxIndex)) {
      originalByIndex.set(block.docxIndex, block)
    }
  }
  const visibleOriginalOrder = originalBlocks
    .filter((block) => !block.hidden && block.docxIndex !== null)
    .map((block) => block.docxIndex) as number[]

  const originalSigs = new Map<number, string>()
  for (const [idx, block] of originalByIndex) {
    originalSigs.set(idx, signatureOfOriginalBlock(block))
  }

  /** 块是否为"锁定/不可删除"（table/image/passthrough/invisibleMarker/锁定段落） */
  const isProtectedAnchor = (idx: number): boolean => {
    const block = originalByIndex.get(idx)
    if (!block) return false
    if (block.invisibleMarker) return true
    if (block.type !== 'paragraph' && block.type !== 'heading' && block.type !== 'listItem') return true
    return paragraphLockReason(block) !== null
  }

  const saveBlocks: Array<Record<string, unknown>> = []
  const usedIndexes = new Set<number>()
  const seenRangeEnds = {
    commentStarts: new Set<string>(),
    commentEnds: new Set<string>()
  }

  for (const entry of input.sequence) {
    if ('anchor' in entry) {
      const idx = entry.anchor
      if (!originalByIndex.has(idx)) {
        warnings.push(`anchor ${idx} not found in original blocks, skipped`)
        continue
      }
      if (usedIndexes.has(idx)) {
        warnings.push(`anchor ${idx} duplicated, skipped`)
        continue
      }
      usedIndexes.add(idx)
      const original = originalByIndex.get(idx)!
      for (const end of ['commentStarts', 'commentEnds'] as const) {
        for (const id of original[end] ?? []) seenRangeEnds[end].add(id)
      }
      saveBlocks.push({ kind: 'original', docxIndex: idx })
      continue
    }

    const edited = entry.edited
    const idx = edited.docxIndex
    const original = idx !== null && idx !== undefined ? originalByIndex.get(idx) : undefined
    const generated = editedToGenerated(edited)

    // 防御：edited 引用了一个非文本块锚点（渲染层 bug）——按原样透传，绝不重建表格/图片
    if (original && idx !== null && !['paragraph', 'heading', 'listItem'].includes(original.type)) {
      if (!usedIndexes.has(idx)) {
        usedIndexes.add(idx)
        saveBlocks.push({ kind: 'original', docxIndex: idx })
      }
      warnings.push(`edited block references non-text anchor ${idx}, passed through as original`)
      continue
    }

    if (
      original &&
      idx !== null &&
      !usedIndexes.has(idx) &&
      originalSigs.get(idx) === signatureOfEditedBlock(edited)
    ) {
      // 未编辑（含改了又改回）：锚点退化——2.1 节契约的内容比较实现
      usedIndexes.add(idx)
      for (const end of ['commentStarts', 'commentEnds'] as const) {
        for (const id of original[end] ?? []) seenRangeEnds[end].add(id)
      }
      saveBlocks.push({ kind: 'original', docxIndex: idx })
      continue
    }

    const replacesOriginal = original !== undefined && idx !== null && !usedIndexes.has(idx)
    if (replacesOriginal) {
      usedIndexes.add(idx)
      for (const end of ['commentStarts', 'commentEnds'] as const) {
        for (const id of original[end] ?? []) seenRangeEnds[end].add(id)
      }
      applyRawPPrLite(generated, original, merge)
    } else if (original) {
      // 拆分孪生：锚点已被前半段消费，此块是新建——剥离只属于原锚点的端点
      delete generated.bookmarks
      delete generated.hiddenBookmarks
      delete generated.sdtShell
    }
    if (!replacesOriginal) {
      // 批注端点只在第一个写出的块上保留（上游同款语义）
      for (const end of ['commentStarts', 'commentEnds'] as const) {
        const list = generated[end] as string[] | undefined
        if (!Array.isArray(list) || list.length === 0) continue
        const fresh = list.filter((id) => !seenRangeEnds[end].has(id))
        for (const id of fresh) seenRangeEnds[end].add(id)
        if (fresh.length > 0) generated[end] = fresh
        else delete generated[end]
      }
    }

    saveBlocks.push({
      kind: 'generated',
      block: generated,
      ...(replacesOriginal && idx !== null ? { docxIndex: idx } : {})
    })
  }

  // 锁定/标记锚点缺失重插（宁滥勿缺）：保持原相对顺序，
  // 插入到序列中第一个比它大的幸存锚点之前，否则追加到末尾。
  let reinserted = 0
  for (const idx of visibleOriginalOrder) {
    if (usedIndexes.has(idx)) continue
    if (!isProtectedAnchor(idx)) continue
    let insertAt = saveBlocks.length
    for (let i = 0; i < saveBlocks.length; i++) {
      const sb = saveBlocks[i]
      const sbIdx = sb.docxIndex as number | undefined
      if (sbIdx !== undefined && sbIdx > idx) {
        insertAt = i
        break
      }
    }
    saveBlocks.splice(insertAt, 0, { kind: 'original', docxIndex: idx })
    usedIndexes.add(idx)
    reinserted += 1
    warnings.push(`protected anchor ${idx} missing from sequence, reinserted`)
  }

  const stats = {
    original: saveBlocks.filter((b) => b.kind === 'original').length,
    generated: saveBlocks.filter((b) => b.kind === 'generated').length,
    deleted: visibleOriginalOrder.filter((idx) => !usedIndexes.has(idx)).length,
    reinserted
  }
  return { saveBlocks, warnings, stats }
}

// ---------------------------------------------------------------------------
// 保存验证链（impl-plan 7.4：zip 结构 + 重解析 + 保真抽查）
// ---------------------------------------------------------------------------

export interface VerifyInput {
  /** saveDocx 输出的字节 */
  savedBytes: Uint8Array
  /** 保存输入中原始块（用于保真抽查与结构比对） */
  originalBlocks: AnyBlock[]
  /** 本次组装的 saveBlocks（判定哪些 original 锚点应当存活） */
  saveBlocks: Array<Record<string, unknown>>
  /** 重解析函数（由 worker 注入，回归脚本注入同一个引擎） */
  reparse: (bytes: Uint8Array) => Promise<{ blocks: AnyBlock[] }>
  /** zip 打开校验（注入 jszip 加载，回归脚本与 worker 共用） */
  loadZip?: (bytes: Uint8Array) => Promise<{ files: Record<string, { dir: boolean; async: (type: string) => Promise<unknown> }> }>
}

export interface VerifyResult {
  ok: boolean
  detail: string
  /** 重新解析后的块树（用于调试/对账），验证失败时也可能存在 */
  reparsedBlocks?: AnyBlock[]
}

function blockSummary(blocks: AnyBlock[]): Array<{ type: string; hidden: boolean; text: string }> {
  return blocks.map((block) => {
    const runs = Array.isArray(block.runs) ? block.runs : []
    return {
      type: String(block.type),
      hidden: Boolean(block.hidden),
      text: runs.map((run) => String((run as R).text ?? '')).join('')
    }
  })
}

/**
 * 验证链三步（任一失败拒绝落盘，原文件不动）：
 * 1. zip 结构：输出可重新解包，word/document.xml 存在；
 * 2. 重解析：parse 不抛异常，可见块数与本次提交的 body 序列一致；
 * 3. 保真抽查：本次以 original 透传的锚点，其 originalXml 中段切片在新 document.xml 中逐字节存在。
 */
export async function verifySavedDocx(input: VerifyInput): Promise<VerifyResult> {
  // —— 第 1 步：zip 结构校验 ——
  let documentXml: string
  try {
    const JSZip = (await import('jszip')).default
    const zip = await JSZip.loadAsync(input.savedBytes)
    const entry = zip.file('word/document.xml')
    if (!entry) return { ok: false, detail: 'zip-structure: missing word/document.xml' }
    documentXml = await entry.async('string')
    if (!documentXml.includes('<w:body') && !documentXml.includes('<w:body>')) {
      return { ok: false, detail: 'zip-structure: document.xml missing body' }
    }
  } catch (err) {
    return { ok: false, detail: `zip-structure: ${err instanceof Error ? err.message : String(err)}` }
  }

  // —— 第 2 步：重解析校验 ——
  let reparsed: { blocks: AnyBlock[] }
  try {
    reparsed = (await input.reparse(input.savedBytes)) as { blocks: AnyBlock[] }
  } catch (err) {
    return { ok: false, detail: `reparse: ${err instanceof Error ? err.message : String(err)}` }
  }
  const visibleReparsed = reparsed.blocks.filter((block) => !block.hidden)
  // body 序列长度 = saveBlocks 长度（引擎自动追加 hidden 尾块）；
  // 合并/删除/拆分后的数量关系由组装保证，这里验证引擎没有静默丢块。
  if (visibleReparsed.length !== input.saveBlocks.length) {
    return {
      ok: false,
      detail: `reparse: visible block count ${visibleReparsed.length} != saved sequence ${input.saveBlocks.length}`,
      reparsedBlocks: reparsed.blocks
    }
  }
  const summaryA = blockSummary(visibleReparsed)
  for (let i = 0; i < input.saveBlocks.length; i++) {
    const sb = input.saveBlocks[i]
    const expectType =
      sb.kind === 'original'
        ? blockSummary(
            input.originalBlocks.filter(
              (b) => !b.hidden && b.docxIndex === (sb.docxIndex as number)
            )
          )[0]?.type
        : sb.kind === 'generated'
          ? String((sb.block as R).type)
          : undefined
    if (expectType && summaryA[i] && summaryA[i].type !== expectType) {
      // table/image/passthrough 重解析后类型可能保持原类；只对文本块类型做强校验，
      // passthrough 家族（含图表等）的类型名以原块为准，直接信任 originalXml 抽查
      if (['paragraph', 'heading', 'listItem'].includes(expectType)) {
        return {
          ok: false,
          detail: `reparse: block ${i} type ${summaryA[i].type} != expected ${expectType}`,
          reparsedBlocks: reparsed.blocks
        }
      }
    }
  }

  // —— 第 3 步：original 锚点透传抽查（全量：v1 文档规模下成本可忽略）——
  let checked = 0
  for (const sb of input.saveBlocks) {
    if (sb.kind !== 'original') continue
    const original = input.originalBlocks.find(
      (block) => !block.hidden && block.docxIndex === (sb.docxIndex as number)
    )
    const xml = original?.originalXml
    if (typeof xml !== 'string' || xml.length < 40) continue
    const mid = xml.slice(Math.floor(xml.length / 3), Math.floor(xml.length / 3) + 40)
    checked += 1
    if (!documentXml.includes(mid)) {
      return {
        ok: false,
        detail: `fidelity: original anchor ${String(sb.docxIndex)} originalXml not found verbatim in output`,
        reparsedBlocks: reparsed.blocks
      }
    }
  }
  return { ok: true, detail: `verified (reparse ${visibleReparsed.length} blocks, fidelity probes ${checked})`, reparsedBlocks: reparsed.blocks }
}

// ---------------------------------------------------------------------------
// 结构对比工具（回归脚本与验收共用）
// ---------------------------------------------------------------------------

export function compareBlockSummaries(
  a: Array<{ type: string; hidden: boolean; text: string }>,
  b: Array<{ type: string; hidden: boolean; text: string }>
): string[] {
  const diffs: string[] = []
  if (a.length !== b.length) diffs.push(`block count: ${a.length} vs ${b.length}`)
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    if (a[i].type !== b[i].type) diffs.push(`block ${i} type: ${a[i].type} vs ${b[i].type}`)
    if (a[i].hidden !== b[i].hidden) diffs.push(`block ${i} hidden differs`)
    if (a[i].text !== b[i].text) diffs.push(`block ${i} text differs (${a[i].text.length} vs ${b[i].text.length} chars)`)
  }
  return diffs
}

export { blockSummary }
