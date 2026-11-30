/**
 * officeedit:* IPC 契约类型（.docx 字节级编辑）。
 *
 * 新架构：渲染层直接持有 genoffice parse 产物（ParsedDoc 含 Map/internal，
 * 不可跨进程 structured-clone），保真装配（saveDocx）也在渲染层完成。
 * 主进程只负责字节级 IO：读字节下发、写前冲突检测、备份与原子写。
 * 主进程按 workspaceRoot+relativePath 键控记录 mtime 基线（无会话概念）。
 *
 * 返回结构统一 { success, data?, error? }（本文件只描述 data 形状）。
 * bytes 以 Uint8Array 跨进程传递——structured-clone 自动复制，不走 base64。
 */

/** officeedit:open 返回：文件字节 + 磁盘指纹 */
export interface OfficeEditOpenResult {
  /** 文件原始字节（渲染层自行 genoffice parse） */
  bytes: Uint8Array
  /** 打开时磁盘 mtime（毫秒），写时冲突检测基线 */
  mtime: number
  size: number
  /** sha256 hex，渲染层可用于脏检测或日志 */
  hash: string
  fileName: string
  /** 加密 OOXML（CFB 容器 + EncryptedPackage 流）：渲染层据此拒绝进入编辑 */
  encrypted?: boolean
}

/** officeedit:write 输入 */
export interface OfficeEditWriteInput {
  workspaceRoot: string
  relativePath: string
  /** 渲染层 saveDocx 装配产物 */
  bytes: Uint8Array
  /** 渲染层持有的基线 mtime（open 或上次成功写盘时下发） */
  baseMtime: number
  /** 冲突裁决后的强制写盘 */
  force?: boolean
}

/** officeedit:write 冲突信息 */
export interface OfficeEditConflictInfo {
  diskMtime: number
  diskSize: number
}

export type OfficeEditWriteResult =
  | { written: true; mtime: number; skipped?: boolean }
  | { conflict: true; diskMtime: number; diskSize: number }
