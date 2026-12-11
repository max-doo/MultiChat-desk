// browser-use 渲染层桥（契约 docs/agent/browser-use-impl-contract.md 第三节）
//
// 职责：
// 1. browser（web）面板 webview 的目标注册表登记/注销 IPC（browseruse:register/unregister-pane）；
// 2. paneId → wcId 本地簿记与等待者分发：browseruse:create-pane 监听方（FreeWorkbenchPage）
//    创建面板后需要「等 webview 就绪拿到 wcId」回执，而登记动作发生在 FreeWebTabView 内部，
//    两侧解耦全靠本模块——登记即 resolve 等待者。
//
// 登记语义与 registerWebviewType 对齐：wcId 只在 webview 元素销毁（组件卸载）时注销，
// 休眠（导航 about:blank）不注销——guest webContents 仍存活，注册表目标保持有效。
// 渲染进程崩溃重建后 wcId 会变化，由 FreeWebTabView 在新一轮 dom-ready 时换绑登记。
//
// IPC 失败一律静默降级：browseruse 注册表是增强能力，登记失败仅意味着 Agent 无法感知
// 该面板，不影响用户正常浏览。

// paneId → 最近登记的 wcId。同 pane 多标签复用同一 paneId 登记时后写覆盖；
// 该 map 仅供创建回执的快速路径参考，精确等待靠 waiters（paneId 全局唯一不复用）。
const paneWcIds = new Map<string, number>()
const wcIdWaiters = new Map<string, Array<(wcId: number) => void>>()

export interface BrowserUsePaneMeta {
  kind?: 'browser' | 'ai'
  surface?: 'workbench' | 'free'
  label?: string
  platformId?: string
}

/** browser / web AI 面板 webview 就绪登记（同 wcId 幂等或更新元数据） */
export function registerBrowserUsePane(
  paneId: string,
  wcId: number,
  url: string,
  meta?: BrowserUsePaneMeta
): void {
  paneWcIds.set(paneId, wcId)
  const waiters = wcIdWaiters.get(paneId)
  if (waiters && waiters.length > 0) {
    wcIdWaiters.delete(paneId)
    for (const resolve of waiters) resolve(wcId)
  }
  void window.api.browserUseRegisterPane({ paneId, wcId, url, ...meta }).catch(() => undefined)
}

/** 登记注销（webview 销毁时调用；仅当簿记仍指向该 wcId 时才清除，避免误删新绑） */
export function unregisterBrowserUsePane(paneId: string, wcId: number): void {
  if (paneWcIds.get(paneId) === wcId) {
    paneWcIds.delete(paneId)
  }
  void window.api.browserUseUnregisterPane({ wcId }).catch(() => undefined)
}

/** 快速路径读取：paneId 当前已登记的 wcId（未登记/未就绪时 undefined） */
export function getBrowserUsePaneWcId(paneId: string): number | undefined {
  return paneWcIds.get(paneId)
}

/**
 * 等待 paneId 的 webview 登记（browseruse:create-pane 回执链路）。
 * 已登记立即返回；超时返回 null（调用方负责回执 error）。超时期间面板被关闭
 * 或 webview 始终未挂载（如留在起始页）都是合法的 null 出口。
 */
export function waitForBrowserUsePaneWcId(paneId: string, timeoutMs: number): Promise<number | null> {
  const existing = paneWcIds.get(paneId)
  if (existing !== undefined) return Promise.resolve(existing)
  return new Promise<number | null>((resolve) => {
    const entry = (wcId: number): void => {
      clearTimeout(timer)
      resolve(wcId)
    }
    const waiters = wcIdWaiters.get(paneId) ?? []
    waiters.push(entry)
    wcIdWaiters.set(paneId, waiters)
    const timer = setTimeout(() => {
      const list = wcIdWaiters.get(paneId)
      if (list) {
        const index = list.indexOf(entry)
        if (index >= 0) list.splice(index, 1)
        if (list.length === 0) wcIdWaiters.delete(paneId)
      }
      resolve(null)
    }, timeoutMs)
  })
}

/**
 * 等待 paneId 的「下一次」登记（复用槽位场景专用）。
 * 与 waitForBrowserUsePaneWcId 的差异：跳过 fast-path——复用已有浏览器槽位时
 * paneWcIds 可能还指向旧标签的 wcId，而 create-pane 回执必须是本次导航
 * 新产生/唤醒的那个 webview；否则 main 侧会把 Agent 引导到用户正在看的旧页面。
 * 空白起始页原地导航也是新挂载 webview（起始页无实体 webview），同样适用。
 */
export function waitForNextBrowserUsePaneWcId(paneId: string, timeoutMs: number): Promise<number | null> {
  return new Promise<number | null>((resolve) => {
    const entry = (wcId: number): void => {
      clearTimeout(timer)
      resolve(wcId)
    }
    const waiters = wcIdWaiters.get(paneId) ?? []
    waiters.push(entry)
    wcIdWaiters.set(paneId, waiters)
    const timer = setTimeout(() => {
      const list = wcIdWaiters.get(paneId)
      if (list) {
        const index = list.indexOf(entry)
        if (index >= 0) list.splice(index, 1)
        if (list.length === 0) wcIdWaiters.delete(paneId)
      }
      resolve(null)
    }, timeoutMs)
  })
}

// 开发态调试/验收钩子：与 __freeWorkbenchStore 同款——CDP 裸 import() 拿到的是幻影模块副本，
// 行为验证必须经应用真实加载路径的同一实例。import.meta.env.DEV 在生产构建被静态替换剔除。
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __browserUseBridge?: object }).__browserUseBridge = {
    paneWcIds,
    registerBrowserUsePane,
    unregisterBrowserUsePane,
    getBrowserUsePaneWcId,
    waitForBrowserUsePaneWcId,
    waitForNextBrowserUsePaneWcId
  }
}
