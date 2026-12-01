/**
 * Agent Diff Review 跨模块集成契约（主控冻结，wave 开发期间勿改语义）。
 *
 * 本文件只放 renderer 内部跨层共享的类型与纯逻辑边界定义：
 * - diff 引擎层（w1：`diffCore`/`diffLinesStructured`/`diffWords`）的输出类型
 * - 审阅 store 层（w3：`store/diffReviewStore.ts`）与投影交互层（w4：`markdown/diff/`）之间的状态契约
 *
 * IPC 契约类型（跨进程）在 `src/shared/types/diffReview.ts`。
 * 坐标系统一约定：所有行区间均为 LF 归一化后的 body 文本或 frontmatter 文本内部坐标（0-based，end 为排他开区间），
 * 见 docs/workbench/workbench-diff-unified-impl-plan.md 3.6。
 */

// ---------- diff 引擎层输出（w1 实现，w3/w4 消费） ----------

/** 结构化行级 diff 的单条操作；区间均为行号，[start, end) 排他开区间 */
export interface StructuredLineOp {
  type: 'keep' | 'insert' | 'delete' | 'modify'
  /** 基线侧行区间（insert 时为空区间） */
  baseStart: number
  baseEnd: number
  /** 当前侧行区间（delete 时为空区间） */
  currStart: number
  currEnd: number
  /** 基线侧行原文（保留双侧全部行内容，手术与高亮的数据源） */
  baseLines: string[]
  /** 当前侧行原文 */
  currLines: string[]
}

/** 结构化行级 diff 结果（按段独立计算：body 或 frontmatter） */
export interface StructuredDiffResult {
  ops: StructuredLineOp[]
  /** 因熔断保护被跳过；熔断结果语义为"未知"，严禁被解读为"无差异"（消亡判定必须排除） */
  truncated: boolean
}

/**
 * 审阅操作单元（hunk）= 连续变更行组（相邻变更 op 之间间隔不超过 1 行保留行即合并）。
 * hunk 只携带行区间与行原文，不携带块归属（块归属是投影层的派生物）。
 */
export interface DiffHunk {
  /** 稳定 id：`${currStart}:${currEnd}:${baseStart}:${baseEnd}` + 类型前缀，重算间同区间同型即同 key（最小化重投复用） */
  id: string
  /** insert=纯新增行；delete=纯删除行（幽灵）；modify=双侧均有内容的变更段 */
  kind: 'insert' | 'delete' | 'modify'
  /** 所在坐标段：body 正文 | frontmatter 段 */
  section: 'body' | 'frontmatter'
  baseStart: number
  baseEnd: number
  currStart: number
  currEnd: number
  baseLines: string[]
  currLines: string[]
}

/** frontmatter hunk 聚合结果：fm diff 非空时整体作为一个 hunk（不分行内展开） */
export interface FrontmatterHunk {
  id: 'frontmatter'
  kind: 'modify' | 'insert' | 'delete'
  section: 'frontmatter'
  baseText: string
  currText: string
}

/** 一次 diff 重算的完整产物（useDiffProjection 发布、store 消费） */
export interface DiffComputation {
  /** body 段 hunk 序列（按 currStart/baseStart 排序） */
  hunks: DiffHunk[]
  /** fm 段聚合 hunk；两侧 fm 均无差异时为 null */
  frontmatterHunk: FrontmatterHunk | null
  /** body 或 fm 任一侧熔断即为 true；熔断产物不得驱动消亡判定 */
  truncated: boolean
  /** 计算输入的指纹（基线文本引用或版本号 + D 文本版本），供最小化重投与失效检测 */
  generation: number
}

// ---------- 审阅 store 层接口（w3 实现，w4 消费） ----------

/** 记录缓存条目状态机：loading=在途；null=无审阅记录；对象=有待审阅记录 */
export type DiffReviewEntryState =
  | { status: 'loading' }
  | { status: 'none' }
  | { status: 'present' }

/** 审阅操作结果；stale 表示执行时刻校验失败（用户编辑优先，操作自动失效） */
export type DiffReviewOpResult =
  | { ok: true }
  | { ok: false; reason: 'stale' | 'conflict' | 'readonly' | 'error'; message?: string }

/** store 对外暴露的操作面（w4 的 DiffReviewLayer 与 pill 只经此面操作） */
export interface DiffReviewActions {
  /** 逐 hunk 接受/拒绝。isNewFile 记录不参与逐 hunk 交互（调用方负责抑制） */
  acceptHunk: (filePath: string, hunk: DiffHunk | FrontmatterHunk) => Promise<DiffReviewOpResult>
  rejectHunk: (filePath: string, hunk: DiffHunk | FrontmatterHunk) => Promise<DiffReviewOpResult>
  /** 文件级批量操作；rejectAll 由调用方先行二次确认 */
  acceptAll: (filePath: string) => Promise<DiffReviewOpResult>
  rejectAll: (filePath: string) => Promise<DiffReviewOpResult>
  /** 撤回最近一次审阅操作（staleness 校验不过返回 reason:'stale'） */
  undoLastOperation: (filePath: string) => Promise<DiffReviewOpResult>
}

/** 逐 hunk 操作的可用性输入（w4 投影层据此决定 hover 按钮呈现） */
export interface HunkInteractivity {
  /** 跨块 modify、零文本块归属失败、isNewFile 记录时为 false——只能走批量操作 */
  perHunkEnabled: boolean
}

// ---------- w3 store ↔ w4 投影编排 集成契约（wave-2 冻结增量） ----------

/**
 * 投影编排层（useDiffProjection）发布给 store 的 diff 摘要信号。
 * 注意：store 不需要完整 diff——staleness 校验靠行区间文本比对（hunk 自带行原文），
 * 摘要信号仅服务消亡检测与 pill 计数。
 */
export interface DiffSignal {
  /** 计算完成时刻的 diff 是否为空（body+fm 均无 hunk）；truncated 时本字段无意义 */
  hasChanges: boolean
  /** body hunk 数 + fm hunk（0/1），pill 计数用 */
  totalHunks: number
  /** 熔断即 true；熔断产物严禁驱动消亡判定 */
  truncated: boolean
  generation: number
}

/**
 * store 对外契约（w3 实现 `useDiffReviewStore` zustand store，w4 消费）。
 * 键空间：所有 Map/Record 以文件绝对路径为键；workspaceRoot 由 store 内部解析
 * （消费方 pane 上下文经 ensureRecord 的 workspaceRoot 参数显式传入，见下）。
 */
export interface DiffReviewStoreContract {
  /**
   * 按绝对路径键的完整记录缓存（含 baselineText）。
   * undefined=未加载；null=无审阅记录；DiffReviewRecord=有待审阅记录。
   */
  records: Record<string, import('../../../shared/types/diffReview').DiffReviewRecord | null | undefined>
  /** 投影编排发布的 diff 摘要信号，按绝对路径键 */
  diffSignals: Record<string, DiffSignal | undefined>
  /** 每文件审阅撤销栈深度（UI 撤回按钮可用性；详细栈为 store 内部状态） */
  undoDepths: Record<string, number>

  /**
   * 确保某文件的审阅记录已加载进缓存（幂等，含 in-flight 去重）。
   * workspaceRoot 由消费方按自身 pane/编辑器上下文解析后显式传入
   * （free workbench pane 的 vaultPath 优先，legacy 回退 workbenchStore.workspacePath）；
   * 文件不在该工作区内时 store 记 null（无审阅）。
   */
  ensureRecord: (absoluteFilePath: string, workspaceRoot: string) => void
  /**
   * 投影编排层发布 diff 摘要信号。store 内部承担消亡检测：
   * 记录存在且非 isNewFile、非 truncated、hasChanges=false 时删除记录（IPC deleteRecord + 缓存清理）。
   * isNewFile 记录不经此通道消亡（空文件仍与"不存在"有差异）。
   */
  publishDiffSignal: (absoluteFilePath: string, signal: DiffSignal) => void
  /** 文件关闭/切换时清理派生缓存（undo 栈按设计为内存态，随文件关闭可弃） */
  releaseFile: (absoluteFilePath: string) => void

  acceptHunk: (absoluteFilePath: string, hunk: DiffHunk | FrontmatterHunk, hint?: DiffReviewOpHint) => Promise<DiffReviewOpResult>
  rejectHunk: (absoluteFilePath: string, hunk: DiffHunk | FrontmatterHunk, hint?: DiffReviewOpHint) => Promise<DiffReviewOpResult>
  acceptAll: (absoluteFilePath: string, hint?: DiffReviewOpHint) => Promise<DiffReviewOpResult>
  rejectAll: (absoluteFilePath: string, hint?: DiffReviewOpHint) => Promise<DiffReviewOpResult>
  undoLastOperation: (absoluteFilePath: string, hint?: DiffReviewOpHint) => Promise<DiffReviewOpResult>
}

/**
 * 操作上下文提示：调用方所在的 pane id。
 * 自由工作台多文件面板并存时，编辑器通道（flush/updateActiveContent/readonly/conflict 判定）
 * 必须落到持有该文件写租约的 pane store；store 内部按 docKey 写租约反查持有者，
 * 无租约或持有者不可达时回退 hint pane，再回退 legacy 工作台。
 */
export interface DiffReviewOpHint {
  paneId?: string
}
