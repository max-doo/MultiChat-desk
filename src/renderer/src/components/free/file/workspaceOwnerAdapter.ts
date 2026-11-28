// 文件面板 vault 激活/注销的 ownerId 登记适配层。
//
// 设计契约（docs/workbench/free-workbench-design-and-dev-plan.md 6.2）：
// 文件面板 vaultPath 激活/切换/关闭时，应以 paneId 作为 ownerId 调用主进程
// workbench:workspace-activate / workbench:workspace-release，维持引用计数。
// preload 已暴露 window.api.workbench.activateWorkspaceOwner/releaseWorkspaceOwner/touchWorkspaceOwner；
// 适配层仍做运行时可探测：若契约漂移（未就绪）则降级 no-op + console.debug，绝不让面板崩溃。

import type {
  WorkspaceActivateResult,
  WorkspaceReleaseResult
} from '../../../../../shared/types/workspaceScope'

interface WorkspaceOwnerBridge {
  activateWorkspaceOwner?: (
    workspaceRoot: string,
    ownerId?: string
  ) => Promise<{ success: boolean; data?: WorkspaceActivateResult; error?: string }>
  releaseWorkspaceOwner?: (
    workspaceRoot: string,
    ownerId?: string
  ) => Promise<{ success: boolean; data?: WorkspaceReleaseResult; error?: string }>
  touchWorkspaceOwner?: (
    workspaceRoot: string,
    ownerId?: string
  ) => Promise<{ success: boolean; error?: string }>
}

function ownerBridge(): WorkspaceOwnerBridge | null {
  if (typeof window === 'undefined') return null
  const api = (window as unknown as { api?: { workbench?: WorkspaceOwnerBridge } }).api
  return api?.workbench ?? null
}

/**
 * 登记 pane 对 vault 的引用。返回主进程解析后的规范化根路径；
 * preload 未就绪或调用失败时返回 null（调用方继续使用原始路径并自行承担 IPC 鉴权结果）。
 */
export async function activateWorkspaceOwnerAdapter(
  workspaceRoot: string,
  ownerId: string
): Promise<string | null> {
  const bridge = ownerBridge()
  if (!bridge?.activateWorkspaceOwner) {
    console.debug(
      '[workspaceOwnerAdapter] preload 尚未暴露 activateWorkspaceOwner，降级 no-op:',
      workspaceRoot,
      ownerId
    )
    return null
  }
  try {
    const res = await bridge.activateWorkspaceOwner(workspaceRoot, ownerId)
    if (!res.success || !res.data) {
      console.warn('[workspaceOwnerAdapter] workspace-activate 失败:', res.error)
      return null
    }
    return res.data.workspaceRoot
  } catch (err) {
    console.warn('[workspaceOwnerAdapter] workspace-activate 异常:', err)
    return null
  }
}

/** 注销 pane 对 vault 的引用；幂等，preload 未就绪时 no-op。 */
export async function releaseWorkspaceOwnerAdapter(
  workspaceRoot: string,
  ownerId: string
): Promise<void> {
  const bridge = ownerBridge()
  if (!bridge?.releaseWorkspaceOwner) {
    console.debug(
      '[workspaceOwnerAdapter] preload 尚未暴露 releaseWorkspaceOwner，降级 no-op:',
      workspaceRoot,
      ownerId
    )
    return
  }
  try {
    await bridge.releaseWorkspaceOwner(workspaceRoot, ownerId)
  } catch (err) {
    console.warn('[workspaceOwnerAdapter] workspace-release 异常:', err)
  }
}

/** 面板聚焦时刷新 owner 活跃时间（下载落盘推断依据）；幂等 no-op 降级。 */
export async function touchWorkspaceOwnerAdapter(
  workspaceRoot: string,
  ownerId: string
): Promise<void> {
  const bridge = ownerBridge()
  if (!bridge?.touchWorkspaceOwner) return
  try {
    await bridge.touchWorkspaceOwner(workspaceRoot, ownerId)
  } catch {
    // 活跃心跳失败可忽略，不影响面板功能
  }
}
