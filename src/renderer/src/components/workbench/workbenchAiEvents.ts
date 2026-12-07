import type { WorkbenchFileNode } from '../../../../shared/types/workbench'
import { useWorkbenchStore } from '../../store/workbenchStore'
import { useAppStore } from '../../store/appStore'

export const WORKBENCH_SEND_FILE_EVENT = 'workbench:send-file-to-ai'
export const WORKBENCH_UPLOAD_NODES_EVENT = 'workbench:upload-nodes-to-ai'
/** 图片右键"发送到 AI 侧边栏"事件：srcURL 可能是 workbench-file:// / blob: / data: / http(s): */
export const WORKBENCH_SEND_IMAGE_EVENT = 'workbench:send-image-to-ai'

export const WORKBENCH_ASK_WEBVIEW_EVENT = 'workbench:ask-webview'

export interface WorkbenchSendFileDetail {
  filePath: string
  fileName: string
  size?: number
  /** 目标 AI 面板实例 id（panelId；缺省经面板路由矩阵定位/创建） */
  target?: string
}

export interface WorkbenchUploadNodesDetail {
  nodes: WorkbenchFileNode[]
  target?: string
}

/**
 * 派发前统一路由：目标未指定或目标不是 AI 面板时经 routeKbPanel 定位/创建 AI 实例
 *（主栏零打扰语义：命中主栏缓存实例迁移副栏激活），保证事件始终携带确定的 panelId——
 * 接收端严格匹配，杜绝多 AI 实例重复消费；
 * 也让出一个宏任务，等刚创建的实例挂载并绑定监听后再派发。
 */
function resolveAiTargetAndDispatch(
  eventName: string,
  detail: { target?: string }
): void {
  const workbench = useWorkbenchStore.getState()
  let target = detail.target
  const hit = target ? workbench.kbPanels[target] : undefined
  if (!hit || hit.kind !== 'ai') {
    target = workbench.routeKbPanel('ai') ?? undefined
  }
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent(eventName, { detail: { ...detail, target } }))
  }, 0)
}

export function requestSendFileToAi(detail: WorkbenchSendFileDetail): void {
  resolveAiTargetAndDispatch(WORKBENCH_SEND_FILE_EVENT, detail)
}

export function requestUploadNodesToAi(detail: WorkbenchUploadNodesDetail): void {
  resolveAiTargetAndDispatch(WORKBENCH_UPLOAD_NODES_EVENT, detail)
}

export interface WorkbenchSendImageDetail {
  srcURL: string
  fileName?: string
  target?: string
}

export interface WorkbenchAskWebviewDetail {
  text: string
  /** 目标网页 AI 面板实例 id */
  target: string | null
}

export function requestAskWebview(detail: WorkbenchAskWebviewDetail): void {
  // 目标 AI 面板可能刚被路由创建，组件尚未挂载绑定监听：
  // 统一让出一个宏任务再派发，避免事件丢给不存在的监听器。
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent(WORKBENCH_ASK_WEBVIEW_EVENT, { detail }))
  }, 0)
}

export function requestSendImageToAi(detail: WorkbenchSendImageDetail): void {
  resolveAiTargetAndDispatch(WORKBENCH_SEND_IMAGE_EVENT, detail)
}

/** AI 面板 webview wcId → 所属面板实例 id，用于「在侧边栏中提问」识别来源并避开它 */
const sidebarWcIdRegistry = new Map<number, string>()

export function registerSidebarWcId(wcId: number, target: string): void {
  sidebarWcIdRegistry.set(wcId, target)
}

export function unregisterSidebarWcId(wcId: number): void {
  sidebarWcIdRegistry.delete(wcId)
}

export function getSidebarTargetByWcId(wcId: number): string | undefined {
  return sidebarWcIdRegistry.get(wcId)
}

/**
 * 「在侧边栏中提问」的面板路由（纯 store 操作，不依赖任何 AI 实例挂载）。
 *
 * 必须挂在 WorkbenchPage 级单例订阅：消费端若在 AI 实例内，
 * 从未创建过 AI 实例的窗口期将没有任何监听者，右键提问静默死路（独立审核 P1-3）。
 *
 * 路由规则（dev-plan 位置×路由落点矩阵）：
 * - 来源为 AI 面板时排除来源面板定位其他 AI 实例（主栏零打扰：
 *   命中主栏缓存迁移副栏激活，命中副栏激活展开）；
 * - 没有其他 AI 实例时新建——平台刻意避开来源平台（同台新开没有对照价值）。
 */
export function routeAskSidebarToPanel({ text, wcId }: { text: string; wcId: number }): void {
  if (!text.trim()) return
  const workbench = useWorkbenchStore.getState()
  const sourcePanelId = getSidebarTargetByWcId(wcId)

  let targetPanelId: string | null = null
  if (sourcePanelId) {
    targetPanelId = workbench.routeKbPanel('ai', { excludePanelId: sourcePanelId })
    if (!targetPanelId) {
      // 无任何其他 AI 实例：新建并避开来源平台
      const sourcePlatform = workbench.kbPanels[sourcePanelId]?.platform
      const fallback = useAppStore.getState().models.find((m) => m.id !== sourcePlatform)?.id
      targetPanelId = useWorkbenchStore.getState().createKbPanel('ai', {
        platform: fallback,
        place: 'secondary'
      })
    }
  } else {
    // 外部来源（编辑器划词/图片等）：标准矩阵路由
    targetPanelId = useWorkbenchStore.getState().routeKbPanel('ai')
  }
  if (!targetPanelId) return

  // 目标面板可能刚被创建，实例尚未挂载绑定监听：让出一个宏任务再派发
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent('workbench:insert-prompt', {
      detail: { prompt: text, target: targetPanelId }
    }))
  }, 0)
}
