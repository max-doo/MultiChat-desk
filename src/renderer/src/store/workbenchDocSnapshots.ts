/**
 * 工作台文档级快照撤销（标签页生命周期）。
 *
 * 定位：即时保存类编辑器在「切换文件」后会重建编辑器实例，原生撤销栈随之丢失。
 * 这里按 工作区+文件路径 记录编辑前的内存快照，让切走再切回仍能找回误删内容。
 *
 * 边界（有意为之）：
 * - 纯内存，应用重启即失效；
 * - 键到标签页生命周期，关闭标签页即清空；
 * - 只在编辑发生「之前」记录一次，切换文件本身不产生新快照，
 *   因此切走再切回时栈顶就是切走前的状态。
 */

const SNAPSHOT_LIMIT = 20

interface DocSnapshot {
  /** 时间正序的版本链：versions[0] 是首次编辑前的状态 */
  versions: string[]
  /** 当前所在版本下标 */
  cursor: number
}

const snapshots = new Map<string, DocSnapshot>()

let suppressRecording = false

/** 撤销/重做自身的回写不应再产生新版本，否则会截断 redo 分支。 */
export function runWithoutDocSnapshot<T>(fn: () => T): T {
  const previous = suppressRecording
  suppressRecording = true
  try {
    return fn()
  } finally {
    suppressRecording = previous
  }
}

/**
 * 记录一次编辑。
 *
 * 原生撤销/重做也会经过 updateActiveContent：若写回的内容正好是版本链上的
 * 某个历史版本，则只移动游标，不新增版本（否则 redo 分支会被自己截断）。
 * 只有真正的新内容才追加版本并截断游标之后的分支。
 */
export function recordDocSnapshot(key: string, prev: string, next: string): void {
  if (prev === next || suppressRecording) return
  let snapshot = snapshots.get(key)
  if (!snapshot) {
    snapshot = { versions: [prev], cursor: 0 }
    snapshots.set(key, snapshot)
  }

  // 原生撤销会产生版本链之外的中间态：把游标位置修正为真实前态，
  // 保留更早的批次边界，后续撤销仍能回到上一条快照。
  if (snapshot.versions[snapshot.cursor] !== prev) {
    snapshot.versions[snapshot.cursor] = prev
  }

  // 写回内容恰好是链上已有版本 → 这是撤销/重做，只移动游标
  const existing = snapshot.versions.indexOf(next)
  if (existing >= 0) {
    snapshot.cursor = existing
    return
  }

  snapshot.versions.length = snapshot.cursor + 1
  snapshot.versions.push(next)
  snapshot.cursor = snapshot.versions.length - 1
  if (snapshot.versions.length > SNAPSHOT_LIMIT + 1) {
    snapshot.versions.shift()
    snapshot.cursor -= 1
  }
}

export function hasDocSnapshotUndo(key: string): boolean {
  const snapshot = snapshots.get(key)
  return !!snapshot && snapshot.cursor > 0
}

export function hasDocSnapshotRedo(key: string): boolean {
  const snapshot = snapshots.get(key)
  return !!snapshot && snapshot.cursor < snapshot.versions.length - 1
}

/** 移动版本游标，返回目标版本内容；无可用版本时返回 null。 */
export function stepDocSnapshot(key: string, direction: 'undo' | 'redo'): string | null {
  const snapshot = snapshots.get(key)
  if (!snapshot) return null
  const nextCursor = direction === 'undo' ? snapshot.cursor - 1 : snapshot.cursor + 1
  if (nextCursor < 0 || nextCursor >= snapshot.versions.length) return null
  snapshot.cursor = nextCursor
  return snapshot.versions[nextCursor]
}

/** 标签页关闭时释放该文档的快照，避免跨会话残留。 */
export function clearDocSnapshot(key: string): void {
  snapshots.delete(key)
}

/** 文档被重命名/移动后迁移快照，保持撤销能力不断链。 */
export function renameDocSnapshot(fromKey: string, toKey: string): void {
  if (fromKey === toKey) return
  const snapshot = snapshots.get(fromKey)
  if (!snapshot) return
  snapshots.delete(fromKey)
  snapshots.set(toKey, snapshot)
}
