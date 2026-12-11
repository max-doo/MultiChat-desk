// 站点权限决定变化的通知总线（P1-1）
//
// 权限决定的写入点分散在两处组件：询问气泡（respond 落盘）与站点设置弹层（set/reset）。
// 两处都需要让「输入框左侧的站点设置图标是否出现」「弹层内列表内容」及时刷新，
// 但没有兄弟组件间的直接引用关系，这里用模块级事件做轻量同步——
// 载荷为发生变化的 origin；null 表示全量失效（兜底）。

type Listener = (origin: string | null) => void

const listeners = new Set<Listener>()

export function emitBrowserPermissionChanged(origin: string | null): void {
  for (const listener of listeners) {
    try {
      listener(origin)
    } catch {
      // 单个订阅者异常不阻断其余订阅
    }
  }
}

export function subscribeBrowserPermissionChanged(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
