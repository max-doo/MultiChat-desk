/**
 * 增量组装引擎（kernel 无关纯逻辑）——架构文档第一节步骤 ⑥ 的实现。
 *
 * 移植自 Lexical 版 `markdownSourceMap.ts` 的
 * collectDirtyTopLevelBlocks / assembleIncrementalMarkdown / CompositeSourceGroup 机制，
 * 剥离全部内核依赖：不 import 任何 TipTap / BlockNote / Lexical 类型，
 * 编辑器侧只暴露「顶层块 key 序列 + serializeOne 注入函数」两个抽象。
 *
 * 与 Lexical 原版的语义偏差（逐条记录在文件尾部注释 DESIGN NOTES）：
 *  D1 首块 gapBefore 统一透传（原文档头部前导空白不再因首块被编辑而丢失）
 *  D2 拆组不永久锁定（undo 恢复组完整后组重新可用）
 *  D3 组成员 baseline 统一走 markDirty 懒捕获（去掉载入期批量序列化）
 *  D4 本模块只组装 body；envelope（BOM/frontmatter/EOL/尾换行）由调用方 join
 *  D5 invalidateBaselines 是兜底逃生舱，不是常规 undo/redo 路径的必做动作
 *  D6 拆组后组头块沿用组的原始 gapBefore（原版丢组 gap 一律回落默认空行）
 */

import type { IrBlock } from './irTypes'
import { convertEol, detectDominantEol, type MarkdownEol } from './envelope'

/**
 * 初始化条目：一个原始 IR 块与其在编辑器中的初始顶层块 key 的绑定。
 * keys.length === 1：普通 1:1 绑定。
 * keys.length > 1：composite group——一个原始块（典型为多行/多段引用）被适配层
 * 拆成多个相邻编辑器块，这些 key 按文档顺序登记为一组。
 * 集成方（w4）在构建初始文档时按顺序把 IrBlock 与编辑器块 id 拉链对齐填入。
 */
export interface FidelityInitBlock {
  ir: Pick<IrBlock, 'kind' | 'rawText' | 'gapBefore'> & Partial<IrBlock>
  keys: string[]
}

/** 组装时编辑器当前顶层块的最小快照（adapter 负责过滤 pendingInsert 等容器） */
export interface FidelityCurrentBlock {
  key: string
  /** 是否为顶层空段落（无文本且无装饰子节点），影响块间 fallback 空行规则 */
  isEmptyParagraph?: boolean
}

/**
 * 单块序列化注入：返回该块的 markdown 导出（LF 换行、无尾部 EOL），
 * 节点不可导出时返回 null（引擎内按空串处理）。
 */
export type FidelitySerializeOne = (blockKey: string) => string | null

/** 普通块的绑定记录 */
export interface BlockBinding {
  /** 该原始块在编辑器中的初始顶层块 key */
  key: string
  rawText: string
  gapBefore: string
  kind: string
  /** 首 80 字符空白归一摘要（对齐 Lexical textHint 的信息量；当前仅诊断用） */
  textHint: string
}

interface PlainEntry {
  type: 'plain'
  index: number
  ir: FidelityInitBlock['ir']
  binding: BlockBinding
}

interface GroupEntry {
  type: 'group'
  index: number
  ir: FidelityInitBlock['ir']
  /** 组内成员 key，按文档顺序 */
  keys: string[]
  /** 整组透传字节 = ir.rawText */
  rawSlice: string
  gapBefore: string
}

type FidelityEntry = PlainEntry | GroupEntry

export interface FidelitySession {
  /** 原始 body 原文（快速路径零拷贝返回的依据） */
  readonly body: string
  /** 组装期换行符：默认探测 body 主导 EOL，可用 options.eol 覆盖为 envelope.eol */
  readonly eol: MarkdownEol
  /** 最后一块之后的原样字节（含末行 EOL），拼装末尾原样追加 */
  readonly trailingGap: string
  /** 载入时的顶层 key 顺序（含组成员逐个），用于判定结构是否回到初始态 */
  readonly originalOrder: string[]
  /** 当前 dirty 的编辑器块 key 集合（assemble 命中 baseline 恢复透传时会清除） */
  readonly dirty: Set<string>
  /**
   * 兜底逃生舱：清空全部 baseline，并把当前仍存在于绑定表中的块统一标 dirty，
   * 之后的组装退化为「全部按导出 + 原文透传仅用于干净块」之外的保守形态。
   * **不要**在常规 undo/redo 路径调用——undo/redo 的正确语义依赖 baseline
   * 存活（diff 重标 dirty → 导出 === baseline → 恢复透传并清 dirty）。
   * Lexical 原版的「undo 全量失效」失效的是单块导出缓存，本架构不缓存导出，
   * 该机制无对应物；本方法仅用于 diff 追踪不可信时放弃恢复、保证内容正确。
   */
  invalidateBaselines(): void
  /**
   * 登记脏块。仅在块「首次变脏」时记录 baselineSerialized（撤销比对用），
   * 之后同 key 重复调用不会覆盖首次 baseline；块恢复透传清 dirty 后 baseline 一并清除，
   * 下一轮编辑以全新 prev 状态重新捕获。
   * baselineSerialized 应是编辑**之前**该块 serializeOne 的结果；
   * 新块（无原始绑定）不需要也不应提供。
   */
  markDirty(blockKey: string, baselineSerialized?: string): void
}

/** 引擎内部会话实现（字段不暴露给外部类型） */
interface SessionImpl extends FidelitySession {
  entries: FidelityEntry[]
  keyToEntry: Map<string, FidelityEntry>
  /** key → 该 key 所属成员在组内的 ordinal（仅组 entry） */
  keyToGroupOrdinal: Map<string, number>
  baselines: Map<string, string>
}

function buildTextHint(rawText: string): string {
  return rawText.replace(/\s+/g, ' ').trim().slice(0, 80)
}

export interface CreateFidelitySessionOptions {
  /** 覆盖换行符（应传 envelope.eol）；缺省时探测 body 主导 EOL */
  eol?: MarkdownEol
  /** 直接采用解析器给出的 trailingGap；缺省时从 tiling 推导 */
  trailingGap?: string
}

/**
 * 以解析产物初始化保真会话。
 * blocks 必须与 body 构成逐字节 tiling：concat(gapBefore + rawText) + trailingGap === body。
 * 违反 tiling（解析器 bug 或块序列与 body 不对应）时直接抛错——保真链失效比
 * 静默产出错误字节更安全。
 */
export function createFidelitySession(
  body: string,
  blocks: ReadonlyArray<FidelityInitBlock>,
  options?: CreateFidelitySessionOptions
): FidelitySession {
  const entries: FidelityEntry[] = []
  const keyToEntry = new Map<string, FidelityEntry>()
  const keyToGroupOrdinal = new Map<string, number>()
  const originalOrder: string[] = []

  let cursor = 0
  blocks.forEach((item, index) => {
    if (item.keys.length === 0) {
      throw new Error(`fidelity: entry ${index} has no editor keys`)
    }
    if (!body.startsWith(item.ir.gapBefore, cursor)) {
      throw new Error(`fidelity: tiling mismatch at entry ${index} gapBefore`)
    }
    cursor += item.ir.gapBefore.length
    if (!body.startsWith(item.ir.rawText, cursor)) {
      throw new Error(`fidelity: tiling mismatch at entry ${index} rawText`)
    }
    cursor += item.ir.rawText.length

    for (const key of item.keys) {
      if (keyToEntry.has(key)) {
        throw new Error(`fidelity: duplicated editor key "${key}"`)
      }
    }

    let entry: FidelityEntry
    if (item.keys.length === 1) {
      entry = {
        type: 'plain',
        index,
        ir: item.ir,
        binding: {
          key: item.keys[0],
          rawText: item.ir.rawText,
          gapBefore: item.ir.gapBefore,
          kind: item.ir.kind,
          textHint: buildTextHint(item.ir.rawText)
        }
      }
    } else {
      entry = {
        type: 'group',
        index,
        ir: item.ir,
        keys: item.keys.slice(),
        rawSlice: item.ir.rawText,
        gapBefore: item.ir.gapBefore
      }
      item.keys.forEach((key, ordinal) => {
        keyToGroupOrdinal.set(key, ordinal)
      })
    }
    entries.push(entry)
    for (const key of item.keys) {
      keyToEntry.set(key, entry)
    }
    originalOrder.push(...item.keys)
  })

  const trailingGap = options?.trailingGap ?? body.slice(cursor)
  if (options?.trailingGap !== undefined && cursor + options.trailingGap.length !== body.length) {
    throw new Error('fidelity: trailingGap does not close the tiling of body')
  }
  if (!body.endsWith(trailingGap)) {
    throw new Error('fidelity: trailingGap is not a suffix of body')
  }

  const dirty = new Set<string>()
  const baselines = new Map<string, string>()

  const session: SessionImpl = {
    body,
    eol: options?.eol ?? detectDominantEol(body),
    trailingGap,
    originalOrder,
    dirty,
    entries,
    keyToEntry,
    keyToGroupOrdinal,
    baselines,
    invalidateBaselines(): void {
      baselines.clear()
      for (const key of keyToEntry.keys()) {
        dirty.add(key)
      }
    },
    markDirty(blockKey: string, baselineSerialized?: string): void {
      if (!dirty.has(blockKey)) {
        dirty.add(blockKey)
        if (baselineSerialized !== undefined) {
          baselines.set(blockKey, baselineSerialized)
        }
      }
    }
  }
  return session
}

/**
 * 增量组装当前文档 body（不含 envelope；BOM/frontmatter/EOL/尾换行由调用方
 * 用 joinMarkdownEnvelope 拼回）。
 *
 * 语义对齐架构文档第一节 ⑥ 与清单 §2.2 写回管道：
 * - 无脏块且结构未变 → 原 body 零拷贝返回
 * - 干净块透传 rawText；脏块经 serializeOne 导出（LF→eol 归一）
 * - 脏块导出 === 首次变脏时记录的 baseline → 判定为 undo/无语义变化，
 *   恢复原文透传并清除 dirty
 * - 完整未破坏的 composite group（成员按原位相邻、组内导出全部 === baseline）
 *   → 整组透传 rawSlice；组内任一真编辑/成员移动/成员删除 → 拆组逐块导出
 * - 块间分隔：有原始 gapBefore 用原值；新块/无 gap 记录时按空段落状态补 1-2 个 eol
 * - trailingGap 原样追加在末尾
 */
export function assembleIncrementalMarkdown(
  session: FidelitySession,
  currentBlocks: ReadonlyArray<FidelityCurrentBlock>,
  serializeOne: FidelitySerializeOne
): string {
  const impl = session as SessionImpl
  const eol = session.eol
  const dirty = session.dirty
  const baselines = impl.baselines

  // 快速路径：无脏块且顶层 key 序列与载入时完全一致 → 字节级零拷贝
  if (dirty.size === 0) {
    if (currentBlocks.length === session.originalOrder.length) {
      let same = true
      for (let i = 0; i < currentBlocks.length; i++) {
        if (currentBlocks[i].key !== session.originalOrder[i]) {
          same = false
          break
        }
      }
      if (same) {
        return session.body
      }
    }
  }

  // —— 退化形态：逐句移植 Lexical 原版的两个 empty-document 检查 ——
  const firstKey = currentBlocks[0]?.key ?? ''
  const singleEmptyPara = currentBlocks.length === 1 && currentBlocks[0].isEmptyParagraph === true
  if (
    currentBlocks.length === 0 ||
    (singleEmptyPara && impl.entries.length === 0 && dirty.size === 0)
  ) {
    if (impl.entries.length === 0 && !dirty.has(firstKey)) {
      // 原本就无内容且未被编辑：透传原 body（保留载入时的空白形态）
      return session.body
    }
    return ''
  }
  if (singleEmptyPara && dirty.size > 0) {
    // 原本非空但被用户删光为单个空段落：该段落若非原始空白块绑定则输出空
    const entry = impl.keyToEntry.get(firstKey)
    const firstRaw = entry !== undefined && entry.type === 'plain' ? entry.ir.rawText : undefined
    if (firstRaw === undefined || firstRaw.trim() !== '') {
      return ''
    }
  }

  const exportOne = (key: string): string => serializeOne(key) ?? ''

  const parts: string[] = []
  let prevEmittedEmpty = false
  let hasEmittedAny = false
  let i = 0

  while (i < currentBlocks.length) {
    const snap = currentBlocks[i]
    const entry = impl.keyToEntry.get(snap.key)

    // 1. composite group：仅当扫描位置恰好落在组头（ordinal 0）时做整组判定
    if (
      entry !== undefined &&
      entry.type === 'group' &&
      impl.keyToGroupOrdinal.get(snap.key) === 0
    ) {
      let intact = i + entry.keys.length <= currentBlocks.length
      const unchangedDirtyKeys: string[] = []
      if (intact) {
        for (let k = 0; k < entry.keys.length; k++) {
          const nodeKey = currentBlocks[i + k].key
          if (nodeKey !== entry.keys[k]) {
            intact = false
            break
          }
          if (!dirty.has(nodeKey)) continue
          const baselineExport = baselines.get(nodeKey)
          const currentExport = serializeOne(nodeKey)
          if (baselineExport === undefined || currentExport === null || currentExport !== baselineExport) {
            intact = false
            break
          }
          unchangedDirtyKeys.push(nodeKey)
        }
      }

      if (intact) {
        // 组完整且组内无真编辑（undo 回原的 dirty 在此一并清除）→ 整组透传
        for (const nodeKey of unchangedDirtyKeys) {
          dirty.delete(nodeKey)
          baselines.delete(nodeKey)
        }
        if (!hasEmittedAny) {
          // D1：首块 gapBefore 含文档头部前导空白，统一透传
          parts.push(entry.gapBefore)
        } else if (entry.gapBefore.length > 0) {
          parts.push(entry.gapBefore)
        } else {
          parts.push(!prevEmittedEmpty ? eol + eol : eol)
        }
        parts.push(entry.rawSlice)
        hasEmittedAny = true
        prevEmittedEmpty = false
        i += entry.keys.length
        continue
      }
      // 组被破坏：落入逐块处理。组成员没有独立 rawText 可透传，
      // 同 Lexical 原版语义——一律逐块导出。D2：不永久锁定 broken，
      // undo 恢复完整后下轮组装重新回到 intact 透传。
    }

    // 2. 单块处理
    const isGroupMember = entry !== undefined && entry.type === 'group'
    const isEmptyPara = snap.isEmptyParagraph === true
    let blockText: string
    let bound = false

    if (entry !== undefined && entry.type === 'plain') {
      bound = true
      if (!dirty.has(snap.key)) {
        // 干净块：原文逐字节透传
        blockText = entry.binding.rawText
      } else {
        const currentExport = exportOne(snap.key)
        const baselineExport = baselines.get(snap.key)
        if (baselineExport !== undefined && currentExport === baselineExport) {
          // undo/无语义变化：恢复透传并清 dirty
          dirty.delete(snap.key)
          baselines.delete(snap.key)
          blockText = entry.binding.rawText
        } else {
          blockText = convertEol(currentExport, eol)
        }
      }
    } else {
      // 新块（无原始绑定）与拆组后的组成员：逐块导出
      blockText = convertEol(exportOne(snap.key), eol)
    }

    // 块间分隔符（D1：gapBefore 统一适用于所有位置的绑定块，含首位）
    const isGroupHead =
      isGroupMember && entry !== undefined && entry.type === 'group' && impl.keyToGroupOrdinal.get(snap.key) === 0
    if (!hasEmittedAny) {
      if (bound && entry !== undefined && entry.type === 'plain') {
        parts.push(entry.binding.gapBefore)
      } else if (isGroupHead && entry !== undefined && entry.type === 'group') {
        parts.push(entry.gapBefore)
      }
    } else if (bound && entry !== undefined && entry.type === 'plain' && entry.binding.gapBefore.length > 0) {
      parts.push(entry.binding.gapBefore)
    } else if (isGroupHead && entry !== undefined && entry.type === 'group' && entry.gapBefore.length > 0) {
      // 拆组后的组头块：保留组的原始前置空白（D6：Lexical 原版此处丢组 gap）
      parts.push(entry.gapBefore)
    } else {
      parts.push(!isEmptyPara && !prevEmittedEmpty ? eol + eol : eol)
    }

    parts.push(blockText)
    hasEmittedAny = true
    prevEmittedEmpty = isEmptyPara
    i++
  }

  parts.push(session.trailingGap)
  return parts.join('')
}

/*
 * DESIGN NOTES —— 与 Lexical 原版逐条对照的语义偏差及理由
 *
 * D1【首块 gapBefore 统一透传】
 *   Lexical 原版把文档头部前导空白单独存为 leadingGap，仅当「干净原始首块仍在
 *   首位」时才输出；首块一旦被编辑，头部空白静默丢失（疑似 latent bug，
 *   未被清单 §2.1 规则 2 覆盖的边角）。新版 IR 契约把头部空白并入首块
 *   gapBefore（铁律 concat(gapBefore+rawText)+trailingGap === body），
 *   本引擎因此对绑定块统一使用 gapBefore——首位脏块也能保住头部空白。
 *   代价：与原版一致地，块被重排到首位时会带着自己的块间 gap（gap 随块走，
 *   与清单 §2.1 规则 5「拖拽保原文」同哲学）。
 *
 * D2【拆组不永久锁定】
 *   Lexical 原版 group.broken 一旦置位终身有效，即使 undo 删除操作恢复组的
 *   完整相邻关系，组也永久退化为逐块导出。新版把 broken 降级为「本轮组装
 *   不满足 intact 条件」的瞬时判定——undo 恢复后组自动回到整组透传。
 *   真编辑场景行为完全一致（intact 校验含导出 === baseline）。
 *
 * D3【组成员 baseline 懒捕获】
 *   Lexical 原版在载入后立刻对组内每个节点做整批单块导出
 *   （initializeCompositeGroupBaselines），因为 dirty 收集路径拿不到组成员的
 *   baseline。新版 dirty 识别改由 adapter 的文档 diff 驱动，markDirty(key,
 *   baselineSerialized) 天然携带 prev 状态导出，普通块与组成员统一懒捕获，
 *   载入期零序列化开销。
 *
 * D4【只组装 body】
 *   Lexical 原版 assembleIncrementalMarkdown 内部直接 joinMarkdownEnvelope
 *   返回全文。新版按架构管道把 ⑥（body 组装）与 ⑦（envelope 拼接）拆开：
 *   本函数返回 body，调用方再 joinMarkdownEnvelope(envelope, body)。
 *   frontmatter 走 envelope 通道，与正文互不相干（清单 §2.1 规则 6）。
 *
 * D6【拆组后组头保留组 gap】
 *   Lexical 原版组成员完全没有原文锚（nodeKeyToBlockId 不含组内 key），
 *   拆组后连组头块的 gapBefore 也丢失，一律按默认空行规则补 eol。
 *   新版组头块在拆组后仍沿用组的原始 gapBefore（非空时），空白字节保留更多；
 *   组内其余成员（ordinal > 0）与原版一致走默认空行规则。
 *
 * D5【invalidateBaselines 语义】
 *   清单 §2.2「undo/redo tag 全量失效导出缓存」失效的是 Lexical 的
 *   exportedBlockCache——防 undo 后命中陈旧导出。本架构按架构文档「undo/redo」
 *   决策行不缓存导出结果，每轮 flush 重算，该失效机制没有对应物。
 *   而 baseline 恰恰是 undo 恢复透传的判定依据，绝不能在 undo/redo 时失效，
 *   否则清单 §2.4 步骤 5（撤销回原恢复字节）必然失败。因此本方法定位为
 *   diff 追踪不可信时的保守兜底（放弃恢复、保证内容不错误），
 *   常规 undo/redo 路径不需要任何调用。
 */
