/**
 * Agent Diff Review 审阅状态 store（设计文档 5.5/5.8，统一实施文档 3.6/5.2）。
 *
 * 职责：
 * - 按文件绝对路径键的审阅记录缓存（IPC diffReview:getRecord）+ diffReview:changed 事件增量刷新
 * - publishDiffSignal 消亡检测（非 isNewFile、非 truncated、无变更 → 删除记录）
 * - 审阅操作事务：前置闸（readonly/conflict）→ 强制 flush → staleness 校验 →
 *   undo 快照 → 行区间手术 → joinMarkdownEnvelope 重组 → updateActiveContent 整组重载 → 基线重写
 * - 审阅撤销栈（内存态，上限 20，undo-only，staleness 懒惰失效）
 * - 大文档降级通道：编辑器不可用（oversized）时批量操作直接写盘 + watcher 重载
 *
 * 坐标系契约：手术行区间为 LF 归一化、fm/body 分段坐标（见 diffSurgery 模块头）。
 * fm 段文本提取唯一定义在 diffSurgery.splitSectionsLf——投影层与校验共用该口径。
 *
 * 并发约束：同一文件的审阅操作经 per-file promise 链串行化（区间手术的正确性前提）。
 */
import { create } from 'zustand'
import type { DiffReviewRecord } from '../../../shared/types/diffReview'
import { assembleHunks, diffLinesStructured } from '../utils/diffLinesStructured'
import { splitLines } from '../utils/diffCore'
import {
  applyFrontmatterHunk,
  applyHunkOnLines,
  batchAcceptAll,
  batchRejectAll,
  envelopeShapeOf,
  joinLinesLf,
  reassembleEnvelope,
  splitSectionsLf,
  type SectionText
} from '../utils/diffSurgery'
import type {
  DiffHunk,
  DiffReviewOpHint,
  DiffReviewOpResult,
  DiffReviewStoreContract,
  DiffSignal,
  FrontmatterHunk
} from '../utils/diffReviewContract'
import { getWorkbenchPaneStore } from './workbenchStore'
import type { WorkbenchStore } from './workbenchStore'
import { getDocLease, normalizeDocKey } from './workbenchDocLease'
import { LEGACY_FILE_PANE_ID } from './workbenchFlusherRegistry'
import type { StoreApi, UseBoundStore } from 'zustand'

const UNDO_STACK_LIMIT = 20

// ---------- 路径工具（Windows 大小写不敏感、分隔符归一） ----------

function normalizeAbsolute(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/\/+$/, '')
}

function lowerPath(filePath: string): string {
  return normalizeAbsolute(filePath).toLowerCase()
}

function toWorkspaceRelative(absoluteFilePath: string, workspaceRoot: string): string | null {
  const file = normalizeAbsolute(absoluteFilePath)
  const root = normalizeAbsolute(workspaceRoot)
  if (lowerPath(file) === lowerPath(root)) return null
  const prefix = lowerPath(root) + '/'
  if (!lowerPath(file).startsWith(prefix)) return null
  // 相对路径段按原文件名大小写保留（存储 key 为 posix 相对路径）
  return file.slice(root.length + 1)
}

/**
 * isActive 判定：paneState.activeFilePath 在 store 中是**工作区相对路径**（CDP 实证），
 * 但 legacy/部分调用路径可能是绝对路径——两侧统一归一到工作区相对 posix 口径比较，
 * 绝不直接拿相对路径与绝对路径做字符串相等（永远不等的根因级 bug）。
 */
function isSameWorkspaceFile(
  activeFilePath: string,
  absoluteFilePath: string,
  workspaceRoot: string
): boolean {
  const fileRel = toWorkspaceRelative(absoluteFilePath, workspaceRoot)
  if (!fileRel) return false
  const activeNorm = normalizeAbsolute(activeFilePath)
  // activeFilePath 为绝对路径时先归一；相对路径直接采用（posix 化已统一分隔符）
  const activeRel = toWorkspaceRelative(activeNorm, workspaceRoot) ?? activeNorm
  return activeRel.toLowerCase() === fileRel.toLowerCase()
}

/**
 * fm 段行级相等（校验层规范化）：两侧按行切分后**丢弃连续末尾空行**再逐行严格相等。
 * 背景：投影层 buildFrontmatterHunk 的文本是 join('\n') 无尾换行形态，手术层 splitSectionsLf
 * 规范化提取有尾换行；且 fm 内尾部的空行在序列化重组中不可表达（fmBlockLf 恒以单尾换行收尾），
 * "同一 fm 内容的不同尾换行排版"在校验层必须等价——否则校验系统性误 stale。
 * 注意这是校验层规范化：手术输入仍以 splitSectionsLf 提取的真实文本为基准，不消费调用方文本。
 */
function fmLinesEqual(a: string, b: string): boolean {
  const stripTrailingEmpties = (lines: string[]): string[] => {
    let end = lines.length
    while (end > 0 && lines[end - 1] === '') end--
    return lines.slice(0, end)
  }
  const la = stripTrailingEmpties(splitLines(a))
  const lb = stripTrailingEmpties(splitLines(b))
  if (la.length !== lb.length) return false
  return la.every((line, i) => line === lb[i])
}

// ---------- 模块级内部状态（不进 zustand 快照） ----------

/** 每文件的 undo 快照栈（内存态，设计 5.8：不做 redo、不做持久化） */
interface UndoEntry {
  preBaseline: string | null
  preD: string
  postD: string
  /** 新建文件拒绝路径：该操作的 D 侧效果是删除文件 */
  deletedFile: boolean
}
const undoStacks = new Map<string, UndoEntry[]>()
/** 可撤回文件的 recency 队列（最近操作在末尾）——全局 Ctrl+Alt+Z 撤回"最近一次审阅操作"的定位依据 */
const undoRecency: string[] = []
/** 文件绝对路径键 → 工作区根（事件增量刷新的反查依据） */
const workspaceAssoc = new Map<string, string>()
/** in-flight 加载去重 */
const inflightLoads = new Set<string>()
/**
 * per-key fetch 代际计数：ensureRecord/refreshRecord 的 getRecord 是竞态面——
 * 事件触发的新 fetch 先返回后，早先发起的陈旧 fetch 晚解析会把旧数据覆盖回 store。
 * 每次发起 fetch 前递增并捕获本代 epoch，写回前校验仍是当前代，否则丢弃。
 */
const fetchEpochs = new Map<string, number>()

function nextFetchEpoch(key: string): number {
  const epoch = (fetchEpochs.get(key) ?? 0) + 1
  fetchEpochs.set(key, epoch)
  return epoch
}
/** per-file 操作串行链 */
const opChains = new Map<string, Promise<unknown>>()

function enqueue<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const prev = opChains.get(key) ?? Promise.resolve()
  const next = prev.then(operation, operation)
  const stored = next.then(() => undefined, () => undefined)
  opChains.set(key, stored)
  void stored.finally(() => {
    if (opChains.get(key) === stored) opChains.delete(key)
  })
  return next
}

function pushUndo(key: string, entry: UndoEntry): void {
  const stack = undoStacks.get(key) ?? []
  stack.push(entry)
  while (stack.length > UNDO_STACK_LIMIT) stack.shift()
  undoStacks.set(key, stack)
  const idx = undoRecency.indexOf(key)
  if (idx >= 0) undoRecency.splice(idx, 1)
  undoRecency.push(key)
}

/** 弹出一个有待撤回操作的文件（跳过空栈/已释放条目） */
function popUndoableKey(): string | null {
  while (undoRecency.length > 0) {
    const key = undoRecency[undoRecency.length - 1]
    const stack = undoStacks.get(key)
    if (stack && stack.length > 0) return key
    undoRecency.pop()
  }
  return null
}

// ---------- 编辑上下文解析 ----------

type PaneStoreApi = UseBoundStore<StoreApi<WorkbenchStore>>

interface OpContext {
  workspaceRoot: string
  relativePath: string
  record: DiffReviewRecord
  /** 编辑器通道（常规）或磁盘通道（大文档降级） */
  channel: 'editor' | 'disk'
  /** D 侧完整文件文本（编辑器通道为 activeFileContent，磁盘通道为读盘内容） */
  dFullText: string
  /** 编辑器通道下目标文件所在的 pane store（多面板写租约持有者） */
  paneStore: PaneStoreApi | null
}

function fail(reason: 'stale' | 'conflict' | 'readonly' | 'error', message?: string): DiffReviewOpResult {
  return { ok: false, reason, message }
}

/**
 * 解析目标文件所在的 pane store：docKey 写租约持有者优先，其次调用方 hint pane，
 * 最后回退 legacy 工作台。store 形状全体一致（同一 createWorkbenchPaneStore 工厂）。
 */
function resolvePaneStore(
  workspaceRoot: string,
  relativePath: string,
  hint?: DiffReviewOpHint
): PaneStoreApi | null {
  const docKey = normalizeDocKey(workspaceRoot, relativePath)
  const lease = getDocLease(docKey)
  if (lease?.ownerPaneId) {
    const owner = getWorkbenchPaneStore(lease.ownerPaneId)
    if (owner) return owner
  }
  if (hint?.paneId) {
    const hinted = getWorkbenchPaneStore(hint.paneId)
    if (hinted) return hinted
  }
  return getWorkbenchPaneStore(LEGACY_FILE_PANE_ID)
}

/**
 * 解析操作上下文。editor 通道要求该文件正是 workbench 当前激活文件；
 * oversized 或编辑器不可用时降级为磁盘通道（统一实施文档 5.2）。
 */
async function resolveContext(
  absoluteFilePath: string,
  record: DiffReviewRecord,
  hint?: DiffReviewOpHint
): Promise<OpContext | DiffReviewOpResult> {
  const workspaceRoot = workspaceAssoc.get(normalizeAbsolute(absoluteFilePath))
  if (!workspaceRoot) return fail('error', '文件未关联工作区（先调 ensureRecord）')
  const relativePath = toWorkspaceRelative(absoluteFilePath, workspaceRoot)
  if (!relativePath) return fail('error', '文件不在工作区内')

  // 候选 pane 按优先级扫描：写租约持有者 → hint pane → legacy 工作台。
  // 只按单一 store 判定 isActive 会在"租约 pane 已切走文件、legacy 仍打开"场景误判落磁盘通道——
  // pane 级 lease 不随活动文件切换释放（lease 语义是写租约而非浏览位置）。
  const candidates: PaneStoreApi[] = []
  const docKey = normalizeDocKey(workspaceRoot, relativePath)
  const leaseOwner = getDocLease(docKey)?.ownerPaneId
  const leaseStore = leaseOwner ? getWorkbenchPaneStore(leaseOwner) : null
  if (leaseStore) candidates.push(leaseStore)
  if (hint?.paneId) {
    const hinted = getWorkbenchPaneStore(hint.paneId)
    if (hinted && !candidates.includes(hinted)) candidates.push(hinted)
  }
  const legacy = getWorkbenchPaneStore(LEGACY_FILE_PANE_ID)
  if (legacy && !candidates.includes(legacy)) candidates.push(legacy)

  for (const paneStore of candidates) {
    const paneState = paneStore.getState()
    const isActive = paneState.activeFilePath != null &&
      isSameWorkspaceFile(paneState.activeFilePath, absoluteFilePath, workspaceRoot)
    if (!isActive) continue
    // 激活但只读/冲突的 pane 优先于磁盘通道裁决（闸语义不可绕过）
    if (paneState.activeFileReadOnly) return fail('readonly')
    if (paneState.saveStatus === 'conflict') return fail('conflict')
    if (!paneState.activeFileOversized) {
      // 编辑器通道：强制 flush 后取同步管道内容
      paneState.flushActiveEditorSync()
      return {
        workspaceRoot,
        relativePath,
        record,
        channel: 'editor',
        dFullText: paneState.activeFileContent,
        paneStore
      }
    }
    // oversized：继续扫描其他 pane 后落磁盘通道
  }

  // 磁盘通道（大文档/编辑器未打开）：读盘取 D——oversized 文件 activeFileContent 为空，
  // 编辑器不可用场景下磁盘即事实源（统一实施文档 5.2：post-state 口径相应为磁盘内容）。
  const res = await window.api.workbench.readFile(workspaceRoot, relativePath)
  if (!res.success || !res.data) return fail('error', res.error ?? '读取文件失败')
  return {
    workspaceRoot,
    relativePath,
    record,
    channel: 'disk',
    dFullText: res.data.content ?? '',
    paneStore: candidates[0] ?? null
  }
}

// ---------- store 定义 ----------

interface DiffReviewStoreState extends DiffReviewStoreContract {
  /** 事件订阅初始化（幂等，模块内一次性） */
  ensureSubscribed: () => void
}

export const useDiffReviewStore = create<DiffReviewStoreState>()((set, get) => {

  const refreshRecord = async (absoluteFilePath: string): Promise<void> => {
    const key = normalizeAbsolute(absoluteFilePath)
    const workspaceRoot = workspaceAssoc.get(key)
    if (!workspaceRoot) return
    const relativePath = toWorkspaceRelative(absoluteFilePath, workspaceRoot)
    if (!relativePath) return
    const epoch = nextFetchEpoch(key)
    const res = await window.api.diffReview.getRecord(workspaceRoot, relativePath)
    if (!res.success) return
    if (fetchEpochs.get(key) !== epoch) return
    set((state) => {
      // 文件已被 release 则不回填
      if (!(key in state.records)) return state
      return { records: { ...state.records, [key]: res.data ?? null } }
    })
  }

  let subscribed = false
  const subscribeEvents = (): void => {
    if (subscribed) return
    if (typeof window === 'undefined' || !window.api?.diffReview?.onChanged) return
    subscribed = true
    window.api.diffReview.onChanged((payload) => {
      const state = get()
      for (const key of Object.keys(state.records)) {
        const root = workspaceAssoc.get(key)
        if (!root) continue
        const rel = toWorkspaceRelative(key, root)
        if (rel === payload.filePath) {
          void refreshRecord(key)
        }
      }
    })
  }

  // ---------- 内部：手术核心 ----------

  interface SurgeryOutcome {
    /** 完整文件手术结果（含信封重组） */
    finalD: string
    finalBaseline: string
    /** D 是否有内容变化（接受操作为 false） */
    dChanged: boolean
    /** 手术生效后记录是否应当消亡 */
    recordDies: boolean
  }

  /**
   * body/fm 两段手术并重组为完整文件文本。
   * 返回 null 表示手术不适用（如 staleness——但调用方应先校验）。
   */
  function performSurgery(
    ctx: OpContext,
    direction: 'accept' | 'reject',
    target:
      | { type: 'hunk'; hunk: DiffHunk }
      | { type: 'fm'; baseText: string; currText: string }
      | { type: 'all' }
  ): SurgeryOutcome {
    const envelope = envelopeShapeOf(ctx.dFullText)
    const dSections = splitSectionsLf(ctx.dFullText)
    const bSections = ctx.record.baselineText !== null
      ? splitSectionsLf(ctx.record.baselineText)
      : { fm: '', body: '' }

    let resultD: SectionText = { ...dSections }
    let resultB: SectionText = { ...bSections }

    if (target.type === 'all') {
      const batchInput = {
        dSections,
        bSections,
        bodyHunks: [] as DiffHunk[],
        fmChanged: dSections.fm !== bSections.fm
      }
      const batch = direction === 'accept' ? batchAcceptAll(batchInput) : batchRejectAll(batchInput)
      resultD = batch.dSections
      resultB = batch.bSections
    } else if (target.type === 'fm') {
      const fmResult = applyFrontmatterHunk(dSections.fm, bSections.fm, direction)
      resultD = { ...resultD, fm: fmResult.newDFm }
      resultB = { ...resultB, fm: fmResult.newBFm }
    } else {
      // 单 hunk：执行时刻重算 Fresh diff（编辑坐标漂移自适应），匹配 kind+锚点区间后按 Fresh 坐标手术
      const fresh = diffLinesStructured(bSections.body, dSections.body)
      if (fresh.truncated) {
        // 熔断 = 未知态，fail-closed 放弃手术由 staleness 校验兜底的调用方拦截——此处按无匹配处理
        throw new Error('diff-truncated')
      }
      const dLines = splitLines(dSections.body)
      const bLines = splitLines(bSections.body)
      const matched = matchFreshHunk(assembleHunks(fresh.ops, 'body'), target.hunk)
      if (!matched) throw new Error('hunk-not-found')
      const surgery = applyHunkOnLines(dLines, bLines, matched, direction)
      resultD = { ...resultD, body: joinLinesLf(surgery.newDLines) }
      resultB = { ...resultB, body: joinLinesLf(surgery.newBLines) }
    }

    const finalD = reassembleEnvelope(resultD.fm, resultD.body, envelope)
    // 基线按 D 的信封重组：B:=D 时与 D 逐字节一致（LF 归一化消亡判定的成立前提）
    const finalBaseline = reassembleEnvelope(resultB.fm, resultB.body, envelope)
    return {
      finalD,
      finalBaseline,
      dChanged: finalD !== ctx.dFullText,
      recordDies: target.type === 'all'
    }
  }

  /**
   * 执行时刻重算 diff 后匹配目标 hunk：按 kind + 双侧行内容严格相等匹配（坐标无关）——
   * 用户在 hunk 上方插行使行号平移后坐标锚点必然失效，内容级匹配正确自愈；
   * 用户在 hunk 区间内编辑则内容失配，操作失效（staleness fail-closed）。
   * 匹配必须唯一：文档中存在多个内容相同的同型 hunk 时拒绝猜测（返回 null），
   * 避免对错误目标执行手术。输入为组装后的 hunk 序列（与 UI 快照同构）。
   */
  function matchFreshHunk(freshHunks: DiffHunk[], hunk: DiffHunk): DiffHunk | null {
    const linesEqual = (a: string[], b: string[]): boolean =>
      a.length === b.length && a.every((line, i) => line === b[i])
    const candidates = freshHunks.filter((fresh) =>
      fresh.kind === hunk.kind &&
      linesEqual(fresh.currLines, hunk.currLines) &&
      linesEqual(fresh.baseLines, hunk.baseLines)
    )
    return candidates.length === 1 ? candidates[0] : null
  }

  // ---------- 内部：应用手术结果 ----------

  async function commitOutcome(
    absoluteFilePath: string,
    ctx: OpContext,
    outcome: SurgeryOutcome
  ): Promise<DiffReviewOpResult> {
    const key = normalizeAbsolute(absoluteFilePath)

    // D 侧写回
    if (outcome.dChanged) {
      if (ctx.channel === 'editor') {
        if (!ctx.paneStore) return { ok: false, reason: 'error', message: '编辑器面板不可达' }
        ctx.paneStore.getState().updateActiveContent(outcome.finalD)
      } else {
        // 磁盘通道：直接写盘 + watcher 重载（统一实施文档 5.2）
        const write = await window.api.workbench.writeFile(ctx.workspaceRoot, ctx.relativePath, outcome.finalD)
        if (!write.success) return { ok: false, reason: 'error', message: write.error ?? '写盘失败' }
      }
    }

    // 基线重写 / 记录消亡
    if (outcome.recordDies) {
      await window.api.diffReview.deleteRecord(ctx.workspaceRoot, ctx.relativePath)
      set((state) => ({ records: { ...state.records, [key]: null } }))
    } else {
      const rewrite = await window.api.diffReview.rewriteBaseline(
        ctx.workspaceRoot, ctx.relativePath, outcome.finalBaseline
      )
      if (rewrite.success) {
        set((state) => {
          const current = state.records[key]
          if (!current) return state
          return {
            records: {
              ...state.records,
              [key]: { ...current, baselineText: outcome.finalBaseline, updatedAt: Date.now() }
            }
          }
        })
      }
    }
    return { ok: true }
  }

  // ---------- 内部：单 hunk / fm / 批量 共用事务骨架 ----------

  async function runHunkOperation(
    absoluteFilePath: string,
    direction: 'accept' | 'reject',
    target:
      | { type: 'hunk'; hunk: DiffHunk }
      | { type: 'fm'; baseText: string; currText: string }
      | { type: 'all' },
    hint?: DiffReviewOpHint
  ): Promise<DiffReviewOpResult> {
    const key = normalizeAbsolute(absoluteFilePath)
    return enqueue(key, async () => {
      const record = get().records[key]
      if (!record) return fail('error', '无审阅记录')
      // isNewFile 记录不走行级手术路径（创建型审阅语义为整文件粒度，公开入口已路由到专用通道）
      if (record.isNewFile) return fail('error', '新建文件审阅不参与行级手术')

      const ctxOrFail = await resolveContext(absoluteFilePath, record, hint)
      if ('ok' in ctxOrFail && ctxOrFail.ok === false) return ctxOrFail
      const ctx = ctxOrFail as OpContext

      // 大文档降级通道（编辑器不可用）不提供逐 hunk 操作——批量手术是文本行区间操作，
      // 逐 hunk 交互依赖编辑器投影定位（统一实施文档 5.2）
      if (target.type === 'hunk' && ctx.channel === 'disk') {
        return fail('error', '编辑器不可用时不支持逐 hunk 操作，请使用文件级批量操作')
      }

      // staleness 校验（设计 5.5 并发保护：执行时刻校验，用户编辑优先）。
      // hunk 目标不做陈旧坐标区间校验——用户在 hunk 上方插行使坐标平移后陈旧校验必然误伤，
      // 真实校验在执行时刻 Fresh diff 重算 + 内容级匹配（performSurgery 内 matchFreshHunk），
      // 坐标平移正确自愈、区间内编辑必然失配。fm 目标无坐标问题，双侧文本直接比对。
      if (target.type === 'fm') {
        const dSections = splitSectionsLf(ctx.dFullText)
        const bSections = record.baselineText !== null ? splitSectionsLf(record.baselineText) : { fm: '', body: '' }
        // 行级比对：投影层 hunk 文本为 join('\n') 无尾换行形态，规范化提取有尾换行——
        // 字符串恒等必然系统性误 stale，真实编辑判别只需逐行一致
        if (!fmLinesEqual(dSections.fm, target.currText) || !fmLinesEqual(bSections.fm, target.baseText)) {
          return fail('stale', 'frontmatter 在审阅操作前有新编辑，该操作已失效')
        }
      }
      // 批量操作无逐 hunk 校验——设计 5.5 的整体校验依赖 UI 快照 diff 对比，
      // 而 store 不持有 hunk 级快照（DiffSignal 只有计数）；700ms 重算节拍+用户操作前所见 diff
      // 为可接受窗口，如实声明：批量接受无害（只收敛基线），批量拒绝在用户于投影后新编辑的
      // 稀有窗口内会覆盖该编辑（编辑器 Ctrl+Z 可挽回正文，基线侧由 undo 栈挽回）。

      let outcome: SurgeryOutcome
      try {
        outcome = performSurgery(ctx, direction, target)
      } catch {
        return fail('stale', '文档结构已变化，该操作已失效')
      }

      // undo 快照：post-state 形式定义为"重载稳定后从同步管道回读"，
      // 但 replaceDocumentBlocks 重载期间 isSyncingFromExternalRef 抑制 onChange——
      // activeFileContent 实践上恒等于手术输出串（设计 5.8 如实声明的等价事实），直接存手术串。
      pushUndo(key, {
        preBaseline: record.baselineText,
        preD: ctx.dFullText,
        postD: outcome.finalD,
        deletedFile: false
      })
      set((state) => ({
        undoDepths: { ...state.undoDepths, [key]: (undoStacks.get(key) ?? []).length }
      }))

      return commitOutcome(absoluteFilePath, ctx, outcome)
    })
  }

  // ---------- 内部：新建文件（创建型审阅）操作 ----------

  async function runNewFileOperation(
    absoluteFilePath: string,
    direction: 'accept' | 'reject',
    hint?: DiffReviewOpHint
  ): Promise<DiffReviewOpResult> {
    const key = normalizeAbsolute(absoluteFilePath)
    return enqueue(key, async () => {
      const record = get().records[key]
      if (!record) return fail('error', '无审阅记录')
      const workspaceRoot = workspaceAssoc.get(key)
      if (!workspaceRoot) return fail('error', '文件未关联工作区')
      const relativePath = toWorkspaceRelative(absoluteFilePath, workspaceRoot)
      if (!relativePath) return fail('error', '文件不在工作区内')
      const paneStore = resolvePaneStore(workspaceRoot, relativePath, hint)
      const paneState = paneStore?.getState() ?? null
      const isActive = paneState?.activeFilePath != null &&
        isSameWorkspaceFile(paneState.activeFilePath, absoluteFilePath, workspaceRoot)
      if (isActive && paneState?.activeFileReadOnly) return fail('readonly')
      if (isActive && paneState?.saveStatus === 'conflict') return fail('conflict')

      if (direction === 'accept') {
        // 接受 = 文件成为既成事实，记录消亡（正文不动）
        await window.api.diffReview.deleteRecord(workspaceRoot, relativePath)
        set((state) => ({ records: { ...state.records, [key]: null } }))
        return { ok: true }
      }

      // 拒绝 = 删除文件（二次确认由调用方 UI 负责）。撤回需要完整内容快照：
      // 编辑器激活时取同步管道内容，否则读盘。
      const oversized = isActive && !!paneState?.activeFileOversized
      if (isActive && !oversized && paneState) paneState.flushActiveEditorSync()
      let contentSnapshot: string
      if (isActive && !oversized && paneState) {
        contentSnapshot = paneState.activeFileContent
      } else {
        const read = await window.api.workbench.readFile(workspaceRoot, relativePath)
        contentSnapshot = read.success && read.data ? read.data.content ?? '' : ''
      }

      const del = await window.api.workbench.deleteNode(workspaceRoot, relativePath)
      if (!del.success) return fail('error', del.error ?? '删除文件失败')
      await window.api.diffReview.deleteRecord(workspaceRoot, relativePath)

      pushUndo(key, {
        preBaseline: null,
        preD: contentSnapshot,
        postD: '',
        deletedFile: true
      })
      set((state) => ({
        records: { ...state.records, [key]: null },
        undoDepths: { ...state.undoDepths, [key]: (undoStacks.get(key) ?? []).length }
      }))
      return { ok: true }
    })
  }

  return {
    records: {},
    diffSignals: {},
    undoDepths: {},

    ensureSubscribed: subscribeEvents,

    ensureRecord: (absoluteFilePath: string, workspaceRoot: string) => {
      const key = normalizeAbsolute(absoluteFilePath)
      workspaceAssoc.set(key, workspaceRoot)
      subscribeEvents()
      const state = get()
      if (key in state.records) {
        if (state.records[key] !== undefined) return
      }
      if (inflightLoads.has(key)) return
      const relativePath = toWorkspaceRelative(absoluteFilePath, workspaceRoot)
      if (!relativePath) {
        set((s) => ({ records: { ...s.records, [key]: null } }))
        return
      }
      inflightLoads.add(key)
      set((s) => ({ records: { ...s.records, [key]: undefined } }))
      const epoch = nextFetchEpoch(key)
      void window.api.diffReview.getRecord(workspaceRoot, relativePath)
        .then((res) => {
          if (!res.success) return
          if (fetchEpochs.get(key) !== epoch) return
          set((s) => {
            if (!(key in s.records)) return s
            return { records: { ...s.records, [key]: res.data ?? null } }
          })
        })
        .finally(() => {
          inflightLoads.delete(key)
        })
    },

    publishDiffSignal: (absoluteFilePath: string, signal: DiffSignal) => {
      const key = normalizeAbsolute(absoluteFilePath)
      set((state) => ({ diffSignals: { ...state.diffSignals, [key]: signal } }))
      // 消亡检测：非 isNewFile、非 truncated、无变更 → 删除记录
      const record = get().records[key]
      if (!record || record.isNewFile || signal.truncated || signal.hasChanges) return
      const workspaceRoot = workspaceAssoc.get(key)
      if (!workspaceRoot) return
      const relativePath = toWorkspaceRelative(absoluteFilePath, workspaceRoot)
      if (!relativePath) return
      void window.api.diffReview.deleteRecord(workspaceRoot, relativePath).then(() => {
        set((state) => {
          if (!(key in state.records)) return state
          return { records: { ...state.records, [key]: null } }
        })
      })
    },

    releaseFile: (absoluteFilePath: string) => {
      const key = normalizeAbsolute(absoluteFilePath)
      undoStacks.delete(key)
      workspaceAssoc.delete(key)
      inflightLoads.delete(key)
      fetchEpochs.delete(key)
      set((state) => {
        const records = { ...state.records }
        const diffSignals = { ...state.diffSignals }
        const undoDepths = { ...state.undoDepths }
        delete records[key]
        delete diffSignals[key]
        delete undoDepths[key]
        return { records, diffSignals, undoDepths }
      })
    },

    acceptHunk: (absoluteFilePath, hunk, hint) => {
      if (isFrontmatterHunk(hunk)) {
        return runHunkOperation(absoluteFilePath, 'accept', {
          type: 'fm', baseText: hunk.baseText, currText: hunk.currText
        }, hint)
      }
      return runHunkOperation(absoluteFilePath, 'accept', { type: 'hunk', hunk }, hint)
    },

    rejectHunk: (absoluteFilePath, hunk, hint) => {
      if (isFrontmatterHunk(hunk)) {
        return runHunkOperation(absoluteFilePath, 'reject', {
          type: 'fm', baseText: hunk.baseText, currText: hunk.currText
        }, hint)
      }
      return runHunkOperation(absoluteFilePath, 'reject', { type: 'hunk', hunk }, hint)
    },

    acceptAll: (absoluteFilePath, hint) => {
      const key = normalizeAbsolute(absoluteFilePath)
      const record = get().records[key]
      if (record?.isNewFile) return runNewFileOperation(absoluteFilePath, 'accept', hint)
      return runHunkOperation(absoluteFilePath, 'accept', { type: 'all' }, hint)
    },

    rejectAll: (absoluteFilePath, hint) => {
      const key = normalizeAbsolute(absoluteFilePath)
      const record = get().records[key]
      if (record?.isNewFile) return runNewFileOperation(absoluteFilePath, 'reject', hint)
      return runHunkOperation(absoluteFilePath, 'reject', { type: 'all' }, hint)
    },

    undoLastOperation: async (absoluteFilePath, hint?: DiffReviewOpHint) => {
      const key = normalizeAbsolute(absoluteFilePath)
      return enqueue(key, async () => {
        const stack = undoStacks.get(key) ?? []
        const entry = stack[stack.length - 1]
        if (!entry) return fail('error', '没有可撤回的审阅操作')

        const workspaceRoot = workspaceAssoc.get(key)
        if (!workspaceRoot) return fail('error', '文件未关联工作区')
        const relativePath = toWorkspaceRelative(absoluteFilePath, workspaceRoot)
        if (!relativePath) return fail('error', '文件不在工作区内')
        const paneStore = resolvePaneStore(workspaceRoot, relativePath, hint)
        const paneState = paneStore?.getState() ?? null
        const isActive = paneState?.activeFilePath != null &&
          isSameWorkspaceFile(paneState.activeFilePath, absoluteFilePath, workspaceRoot)

        // staleness 闸（懒惰失效）：当前内容与该步 post-state 严格相等才可撤回
        if (entry.deletedFile) {
          // 撤回"新建文件拒绝"：先重建已删除的文件再恢复编辑器
          const read = await window.api.workbench.readFile(workspaceRoot, relativePath)
          if (read.success && read.data) {
            return fail('stale', '文件已存在，无法撤回删除')
          }
          const write = await window.api.workbench.writeFile(workspaceRoot, relativePath, entry.preD)
          if (!write.success) return fail('error', write.error ?? '重建文件失败')
          // 重建记录：null 基线幂等重建为 isNewFile 创建型审阅——
          // 撤回后记录恢复原始语义，再拒绝 = 删除文件而非清空文件。
          await window.api.diffReview.rewriteBaseline(workspaceRoot, relativePath, null)
          stack.pop()
          undoStacks.set(key, stack)
          if (stack.length === 0) {
            const rIdx = undoRecency.indexOf(key)
            if (rIdx >= 0) undoRecency.splice(rIdx, 1)
          }
          set((state) => ({
            undoDepths: { ...state.undoDepths, [key]: stack.length },
            records: { ...state.records, [key]: undefined }
          }))
          inflightLoads.delete(key)
          get().ensureRecord(absoluteFilePath, workspaceRoot)
          return { ok: true }
        }

        // 常规撤回路径：校验当前内容 == post-state
        let currentContent: string
        let channel: 'editor' | 'disk'
        if (isActive && !paneState?.activeFileOversized && paneState) {
          paneState.flushActiveEditorSync()
          currentContent = paneState.activeFileContent
          channel = 'editor'
        } else {
          const read = await window.api.workbench.readFile(workspaceRoot, relativePath)
          if (!read.success || !read.data) return fail('stale', '文件不可读，无法安全撤回')
          currentContent = read.data.content ?? ''
          channel = 'disk'
        }
        if (currentContent !== entry.postD) {
          return fail('stale', '文档在审阅操作后有新编辑，无法安全撤回')
        }

        // 恢复 (B, D)：正文整体替换 + 基线幂等重建
        if (entry.preD !== entry.postD) {
          if (channel === 'editor') {
            if (!paneStore) return fail('error', '编辑器面板不可达')
            paneStore.getState().updateActiveContent(entry.preD)
          } else {
            const write = await window.api.workbench.writeFile(workspaceRoot, relativePath, entry.preD)
            if (!write.success) return fail('error', write.error ?? '写盘失败')
          }
        }
        if (entry.preBaseline !== null) {
          await window.api.diffReview.rewriteBaseline(workspaceRoot, relativePath, entry.preBaseline)
        }
        stack.pop()
        undoStacks.set(key, stack)
        if (stack.length === 0) {
          const rIdx = undoRecency.indexOf(key)
          if (rIdx >= 0) undoRecency.splice(rIdx, 1)
        }
        set((state) => ({ undoDepths: { ...state.undoDepths, [key]: stack.length } }))
        void refreshRecord(key)
        return { ok: true }
      })
    }
  }
})

function isFrontmatterHunk(hunk: DiffHunk | FrontmatterHunk): hunk is FrontmatterHunk {
  return hunk.id === 'frontmatter'
}

// ---------- 全局撤回快捷键（Ctrl+Alt+Z） ----------

/**
 * 撤回"最近一次审阅操作"，与文件是否打开无关——undo 栈以文件为键、recency 队列按操作时序定位，
 * 拒绝新建文件后编辑器标签已关闭/pill 已消失的场景由此可达（撤回会重建已删除的文件）。
 * 结果只进 console：pill ↶ 是常规入口，快捷键路径无 UI 承载点时不引入新界面元素。
 */
async function undoMostRecentReviewOperation(): Promise<void> {
  const key = popUndoableKey()
  if (!key) return
  const workspaceRoot = workspaceAssoc.get(key)
  // 释放过的文件不再可达（记录缓存与工作区关联已清理）
  if (!workspaceRoot) return
  const result = await useDiffReviewStore.getState().undoLastOperation(key)
  if (!result.ok) {
    console.warn('[diffReview] 撤回审阅操作失败:', result.reason, result.message ?? '')
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (event) => {
    if ((!event.ctrlKey && !event.metaKey) || !event.altKey || event.shiftKey) return
    if (event.key.toLowerCase() !== 'z') return
    // 编辑器自身的 Ctrl+Z 与输入区 IME 组合不受影响——Ctrl+Alt+Z 键位独占审阅撤回语义
    event.preventDefault()
    void undoMostRecentReviewOperation()
  })
}

// import.meta.env.DEV 在生产构建被静态替换为 false，分支被 tree-shake 剔除。
// CDP 验收必须经真实实例钩子——裸 import() 拿到的是幻影模块副本（仓内既有教训）。
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __diffReviewStore?: typeof useDiffReviewStore }).__diffReviewStore =
    useDiffReviewStore
}
