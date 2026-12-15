// 多工作区文件面板的渲染层共享仓库池（WorkspaceRepoPool）。
// 设计来源：docs/workbench/free-workbench-design-and-dev-plan.md 6.1 三段结构之一。
//
// Repo 按 normalizedRoot 键控共享：同一工作区被多个文件面板打开时，
// Git 状态在途合并锁、外部变更指纹、导图改名对账索引等仓库级并发锁
// 收口到 Repo 实例，避免同一仓库在多个面板中重复排队 IPC。
// 面板级私有防抖（自动保存、搜索、通知等）不放入 Repo——它们属于 pane 生命周期，
// 放进 Repo 会让一个面板的自动保存取消另一个面板的 pending 定时器。
//
// Repo 带引用计数：pane 在 vaultPath 激活/切换/销毁时 acquire/release，
// owners 归零后销毁（与主进程 workspace-activate/release 的 ownerId 模型呼应，
// 但渲染层独立计数，不依赖主进程时序）。

import type { GitStatus, WorkbenchFileNode, WorkspaceLinkEntry, WorkspaceTagInfo } from '../../../shared/types/workbench'

export function normalizeWorkspaceRootKey(root: string): string {
  return root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** 仓库级在途合并锁与缓存：多面板共享同一工作区时只保留一份。 */
export interface WorkspaceRepoLocks {
  gitStatusInFlight: boolean
  gitStatusPending: boolean
  lastGitRefreshAt: number
  lastGitRepoStamp: string | null
  /** 最近一次 loadFileTree 对账产生的改名映射（供 gitPull/merge 同步更新活动文件） */
  lastLoadTreeRelinks: Array<{ from: string; to: string }>
}

export interface WorkspaceRepo {
  /** path.resolve 风格的工作区绝对路径（原始大小写） */
  root: string
  key: string
  locks: WorkspaceRepoLocks
  /** 仓库级共享数据的最新快照（由各 pane 的写路径传播，供新接入 pane 播种） */
  data: {
    fileTree: WorkbenchFileNode[]
    showHiddenFiles: boolean
    workspaceTags: WorkspaceTagInfo[]
    workspaceLinks: WorkspaceLinkEntry[]
    gitStatus: GitStatus | null
  }
  /** 持有该仓库的面板 paneId 集合（渲染层引用计数） */
  owners: Set<string>
}

function createRepoLocks(): WorkspaceRepoLocks {
  return {
    gitStatusInFlight: false,
    gitStatusPending: false,
    lastGitRefreshAt: 0,
    lastGitRepoStamp: null,
    lastLoadTreeRelinks: []
  }
}

const repoPool = new Map<string, WorkspaceRepo>()

export function acquireWorkspaceRepo(root: string, ownerPaneId: string): WorkspaceRepo {
  const key = normalizeWorkspaceRootKey(root)
  let repo = repoPool.get(key)
  if (!repo) {
    repo = {
      root,
      key,
      locks: createRepoLocks(),
      data: { fileTree: [], showHiddenFiles: false, workspaceTags: [], workspaceLinks: [], gitStatus: null },
      owners: new Set()
    }
    repoPool.set(key, repo)
  }
  repo.owners.add(ownerPaneId)
  return repo
}

export function releaseWorkspaceRepo(root: string, ownerPaneId: string): void {
  const key = normalizeWorkspaceRootKey(root)
  const repo = repoPool.get(key)
  if (!repo) return
  repo.owners.delete(ownerPaneId)
  if (repo.owners.size === 0) {
    repoPool.delete(key)
  }
}

export function getWorkspaceRepo(root: string): WorkspaceRepo | null {
  return repoPool.get(normalizeWorkspaceRootKey(root)) ?? null
}

/** 调试/验收用：当前池内仓库快照 */
export function listWorkspaceRepos(): Array<{ root: string; owners: string[] }> {
  return [...repoPool.values()].map((repo) => ({ root: repo.root, owners: [...repo.owners] }))
}

/**
 * 无仓库归属时的面板私有锁槽：pane 未打开工作区时提供落点，
 * 保证动作实现中 rt.locks 永远可写，切换 vault 时整体换绑到目标 Repo。
 */
export function createDetachedRepoLocks(): WorkspaceRepoLocks {
  return createRepoLocks()
}
