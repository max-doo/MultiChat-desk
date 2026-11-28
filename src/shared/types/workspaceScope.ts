/**
 * 多工作区注册池的 IPC 契约（Phase 2a 主进程多工作区解绑）。
 *
 * 语义：前端按 ownerId（通常为 paneId）对工作区根做引用计数登记；
 * 计数归零时主进程才回收 watcher、双链/标签/Git 缓存与 noteManager 工作区资源。
 * 旧单工作区调用不传 ownerId，按 LEGACY_WORKBENCH_OWNER 常量处理，
 * 保持原有"切换即替换"语义。
 */

/** 旧三栏工作台等未传 ownerId 的调用统一归入的保留 owner 键。 */
export const LEGACY_WORKBENCH_OWNER = 'legacy-workbench'

export interface WorkbenchWorkspaceRegistrationInfo {
  workspaceRoot: string
  rootHash: string
  owners: string[]
  /** 最近一次 activate/touch 的时间戳，用于下载落盘的"最近活跃工作区"推断。 */
  lastActiveAt: number
}

export interface WorkspaceActivateResult {
  workspaceRoot: string
  rootHash: string
  owners: string[]
}

export interface WorkspaceReleaseResult {
  workspaceRoot: string
  /** 归零后是否已执行完整回收（unwatch/缓存/noteManager/解除授权）。 */
  released: boolean
  owners: string[]
}
