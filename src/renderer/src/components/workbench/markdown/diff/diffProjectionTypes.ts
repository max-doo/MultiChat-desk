/**
 * Agent Diff Review 投影层共享类型（纯数据契约，无 store/DOM 依赖）。
 *
 * 坐标体系：
 * - hunk 行区间为 body 文本 LF 归一化行号（0-based，end 排他），见统一实施文档 3.6；
 * - PM 位置为 ProseMirror 文档位置；
 * - visibleStart/visibleEnd 为块内可见文本偏移（facade walker 坐标系）。
 */
import type { DiffHunk, FrontmatterHunk } from '../../../../utils/diffReviewContract'

/** 块归属后的 hunk：在冻结契约 hunk 上附加投影/交互所需的块信息 */
export interface AttributedHunk extends DiffHunk {
  /** 主要归属顶层块 key；无法干净归属单个块时为 null */
  blockKey: string | null
  /** hunk 覆盖的全部顶层块 key（文档序） */
  blockKeys: string[]
  /** 跨块 modify、零文本块归属失败、复合段等导致不能逐 hunk 操作时为 false */
  perHunkEnabled: boolean
  /** modify 块内纯文本相等但源码不同：格式修改块（琥珀色整块标识） */
  formatOnly: boolean
  /** exotic/校验失败/跨块等只整块标识时为 true */
  blockOnly: boolean
}

/** 词级展示片段。ins 对应 inline decoration；del 对应 widget 删除线片段 */
export interface WordDisplaySegment {
  kind: 'ins' | 'del'
  text: string
  /** 块内可见文本坐标系区间（curr 侧；del 为空区间，位置表示删除点） */
  currStart: number
  currEnd: number
}

/** 单个块内的词级展示投影 */
export interface BlockWordProjection {
  blockKey: string
  segments: WordDisplaySegment[]
}

/** useDiffProjection 编排产物（React 装配层内部使用） */
export interface DiffProjectionData {
  hunks: AttributedHunk[]
  frontmatterHunk: FrontmatterHunk | null
  wordProjections: Map<string, BlockWordProjection>
  truncated: boolean
  generation: number
}
