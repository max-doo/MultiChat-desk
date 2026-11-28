// 同 absPath 多面板共编的写租约注册表（editorWriterLease）。
// 设计来源：docs/workbench/free-workbench-design-and-dev-plan.md 6.1：
// docBuffers[absPath] 引入 revision + originPaneId + editorWriterLease：
// - 首个打开者可写（富文本/源码）；其余同路径面板只读跟随 revision 同步；
// - HTML 可视化编辑与文档标注投影严格按 absPath 单写租约；
// - 只读面板提示「正在另一面板编辑，点击接管编辑权」，接管走显式 transfer。
//
// 渲染层内部契约，主进程无感知；键用 normalizedRoot + 相对路径复合，
// 天然覆盖跨工作区场景（不同工作区不可能指向同一物理文件的约定前提）。

export interface DocLeaseEntry {
  docKey: string
  /** 当前持有写租约的 paneId；无持有时为 null（条目可能被 follower 订阅保留） */
  ownerPaneId: string | null
  /** 内容修订号：owner 每次发布内存内容 +1 */
  revision: number
  /** owner 发布的最新内存内容（未落盘的编辑中间态）；无发布时为 null */
  latestContent: string | null
}

type DocLeaseListener = (entry: DocLeaseEntry) => void

const leases = new Map<string, DocLeaseEntry>()
const listeners = new Map<string, Set<DocLeaseListener>>()

export function normalizeDocKey(workspaceRoot: string, relativePath: string): string {
  const rootKey = workspaceRoot.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  return `${rootKey}\n${relativePath.replace(/\\/g, '/')}`
}

function emit(docKey: string): void {
  const entry = leases.get(docKey)
  const subs = listeners.get(docKey)
  if (!entry || !subs) return
  for (const listener of subs) listener(entry)
}

export function getDocLease(docKey: string): DocLeaseEntry | null {
  return leases.get(docKey) ?? null
}

/** 获取或创建条目并尝试持有写租约；返回持有者与是否自持。 */
export function acquireDocLease(docKey: string, paneId: string): { owned: boolean; ownerPaneId: string | null } {
  let entry = leases.get(docKey)
  if (!entry) {
    entry = { docKey, ownerPaneId: paneId, revision: 0, latestContent: null }
    leases.set(docKey, entry)
    emit(docKey)
    return { owned: true, ownerPaneId: paneId }
  }
  if (!entry.ownerPaneId) {
    entry.ownerPaneId = paneId
    emit(docKey)
    return { owned: true, ownerPaneId: paneId }
  }
  return { owned: entry.ownerPaneId === paneId, ownerPaneId: entry.ownerPaneId }
}

/** 显式接管写租约：仅 from 与 to 都明确时执行；返回是否成功。 */
export function transferDocLease(docKey: string, fromPaneId: string, toPaneId: string): boolean {
  const entry = leases.get(docKey)
  if (!entry) return false
  if (entry.ownerPaneId && entry.ownerPaneId !== fromPaneId) return false
  entry.ownerPaneId = toPaneId
  entry.revision += 1
  emit(docKey)
  return true
}

/** 释放持有（切文件/销毁面板/关闭标签）；非持有者调用无副作用。 */
export function releaseDocLease(docKey: string, paneId: string): void {
  const entry = leases.get(docKey)
  if (!entry) return
  if (entry.ownerPaneId !== paneId) return
  entry.ownerPaneId = null
  entry.latestContent = null
  emit(docKey)
  // 无任何订阅时直接清理条目，避免长期驻留
  if (!listeners.get(docKey)?.size) {
    leases.delete(docKey)
  }
}

/** owner 发布最新内存内容并推进修订号；非 owner 调用被忽略。 */
export function publishDocContent(docKey: string, paneId: string, content: string): void {
  const entry = leases.get(docKey)
  if (!entry || entry.ownerPaneId !== paneId) return
  entry.latestContent = content
  entry.revision += 1
  emit(docKey)
}

export function subscribeDocLease(docKey: string, listener: DocLeaseListener): () => void {
  let subs = listeners.get(docKey)
  if (!subs) {
    subs = new Set()
    listeners.set(docKey, subs)
  }
  subs.add(listener)
  return () => {
    subs.delete(listener)
    if (subs.size === 0) {
      listeners.delete(docKey)
      // 无订阅且无持有时清理空条目
      const entry = leases.get(docKey)
      if (entry && !entry.ownerPaneId) leases.delete(docKey)
    }
  }
}

/** 面板销毁时释放其名下全部租约 */
export function releaseAllDocLeasesForPane(paneId: string): void {
  for (const [docKey, entry] of [...leases.entries()]) {
    if (entry.ownerPaneId === paneId) {
      releaseDocLease(docKey, paneId)
    }
  }
}

/** 调试/验收用 */
export function listDocLeases(): DocLeaseEntry[] {
  return [...leases.values()].map((entry) => ({ ...entry }))
}
