/**
 * Agent Diff Review 跨进程 IPC 契约（主控冻结）。
 * 通道族 diffReview:*，统一走项目既有 { success, data?, error? } 包装。
 * 设计依据：docs/workbench/agent-diff-review-design.md 3.1/5.1/5.10。
 */

/** 单条审阅记录（不含基线全文，列表/badge 消费） */
export interface DiffReviewRecordSummary {
  /** 工作区相对路径（posix 风格 / 分隔符） */
  filePath: string
  /** 创建型审阅：Agent 新建文件（基线为 null）；接受=记录消亡，拒绝=删除文件 */
  isNewFile: boolean
  baselineCapturedAt: number
  createdBySessionId: string
  updatedAt: number
}

/** 完整记录（含基线全文；isNewFile 时 baselineText 为 null） */
export interface DiffReviewRecord extends DiffReviewRecordSummary {
  baselineText: string | null
  /** 基线重写或记录重建时变化，供主进程拒绝过期的自动清理请求。 */
  revision: string
}

/** diffReview:getRecord —— (workspaceRoot, filePath) → DiffReviewRecord | null */
export interface DiffReviewGetRecordRequest {
  workspaceRoot: string
  /** 工作区相对路径（posix 风格） */
  filePath: string
}

/** diffReview:list —— (workspaceRoot) → DiffReviewRecordSummary[]（文件树 badge 消费；含惰性消亡清理副作用） */
export interface DiffReviewListRequest {
  workspaceRoot: string
}

/**
 * diffReview:rewriteBaseline —— 批准操作后的整基线重写。
 * 语义为幂等重建：记录不存在时按给定基线重建（撤回链在记录消亡后仍可回溯），存在时覆盖。
 * newBaselineText 为 null 时恢复创建型审阅（isNewFile、无 blob）——撤回"新建文件拒绝"的路径；
 * null 与空字符串必须区分：空串表示"原文件存在但为空"，null 表示"文件本不存在"（再拒绝时删除文件而非清空）。
 */
export interface DiffReviewRewriteBaselineRequest {
  workspaceRoot: string
  filePath: string
  newBaselineText: string | null
}

/** diffReview:deleteRecord —— (workspaceRoot, filePath) → void */
export interface DiffReviewDeleteRecordRequest {
  workspaceRoot: string
  filePath: string
  /** 自动清理须提供版本，主进程仅在该版本仍有效且磁盘内容等于基线时删除。 */
  expectedRevision?: string
}

/** diffReview:changed 推送事件载荷（记录创建/基线重写/消亡） */
export interface DiffReviewChangedPayload {
  /** 工作区相对路径（posix 风格）；消亡时携带同路径 */
  filePath: string
  kind: 'created' | 'baseline-rewritten' | 'deleted'
}
