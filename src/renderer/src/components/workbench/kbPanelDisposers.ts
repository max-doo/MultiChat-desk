// 面板实例销毁的资源收口注册表（主/副双栏 redesign）
//
// 「销毁必须是显式动作而非 React 生命周期的副产品」：
// 面板组件在单容器 CSS 排序架构下创建后永不 unmount（销毁除外），
// 因此治理资源（governor 登记、Agent 实例 store、终端 PTY 等）的释放
// 必须由 disposePanel 显式触发，而非依赖 unmount effect。
//
// 注册方：面板内容组件挂载时按 panelId 注册 disposer（幂等覆盖）；
// 消费方：workbenchStore.disposePanel 在切片删除前同步调用。
// 组件 unmount 兜底清理仍然保留（防御窗口销毁/热重载场景），
// 正常销毁路径以本注册表为准。

export type KbPanelDisposer = () => void

const disposers = new Map<string, KbPanelDisposer>()

/** 注册面板实例的销毁清理器；重复注册覆盖前者（StrictMode 双挂载安全） */
export function registerPanelDisposer(panelId: string, disposer: KbPanelDisposer): void {
  disposers.set(panelId, disposer)
}

export function unregisterPanelDisposer(panelId: string): void {
  disposers.delete(panelId)
}

/**
 * 执行并注销面板实例的销毁清理器。
 * 清理器抛错不阻断销毁（销毁是用户显式意图，局部清理失败不应产生孤儿实例）。
 * 返回是否存在过注册项（诊断用）。
 */
export function runPanelDisposer(panelId: string): boolean {
  const disposer = disposers.get(panelId)
  if (!disposer) return false
  disposers.delete(panelId)
  try {
    disposer()
  } catch (error) {
    console.warn(`[kb-panels] disposer error for ${panelId}:`, error)
  }
  return true
}
