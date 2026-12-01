import type { WorkbenchFileNode } from '../../../../shared/types/workbench'
import { useWorkbenchStore, type KbSlotId } from '../../store/workbenchStore'

export const WORKBENCH_SEND_FILE_EVENT = 'workbench:send-file-to-ai'
export const WORKBENCH_UPLOAD_NODES_EVENT = 'workbench:upload-nodes-to-ai'
/** 图片右键"发送到 AI 侧边栏"事件：srcURL 可能是 workbench-file:// / blob: / data: / http(s): */
export const WORKBENCH_SEND_IMAGE_EVENT = 'workbench:send-image-to-ai'

export const WORKBENCH_ASK_WEBVIEW_EVENT = 'workbench:ask-webview'

export interface WorkbenchSendFileDetail {
  filePath: string
  fileName: string
  size?: number
  target?: KbSlotId
}

export interface WorkbenchUploadNodesDetail {
  nodes: WorkbenchFileNode[]
  target?: KbSlotId
}

/**
 * 派发前统一路由：目标未指定时经 focusSlotType 定位/创建 AI 槽位（旁开不顶掉原则），
 * 保证事件始终携带确定的槽位 id——接收端严格匹配，杜绝双 AI 槽位重复消费；
 * 也让出一个宏任务，等刚创建的槽位实例挂载并绑定监听后再派发。
 */
function resolveAiTargetAndDispatch(
  eventName: string,
  detail: { target?: KbSlotId }
): void {
  const workbench = useWorkbenchStore.getState()
  let target = detail.target
  const hit = target ? workbench.sidebarSlots.find((s) => s.id === target && s.type === 'ai') : undefined
  if (!hit) {
    target = workbench.focusSlotType('ai')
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
  target?: KbSlotId
}

export interface WorkbenchAskWebviewDetail {
  text: string
  /** 目标网页 AI 槽位 */
  target: KbSlotId
}

export function requestAskWebview(detail: WorkbenchAskWebviewDetail): void {
  // 目标 AI 槽位可能刚被 focusSlotType 创建/切换，组件尚未挂载绑定监听：
  // 统一让出一个宏任务再派发，避免事件丢给不存在的监听器。
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent(WORKBENCH_ASK_WEBVIEW_EVENT, { detail }))
  }, 0)
}

export function requestSendImageToAi(detail: WorkbenchSendImageDetail): void {
  resolveAiTargetAndDispatch(WORKBENCH_SEND_IMAGE_EVENT, detail)
}

/** AI 侧边栏 webview wcId -> 所属槽位，用于「在侧边栏中提问」识别来源并投到另一个 AI 槽位 */
const sidebarWcIdRegistry = new Map<number, KbSlotId>()

export function registerSidebarWcId(wcId: number, target: KbSlotId): void {
  sidebarWcIdRegistry.set(wcId, target)
}

export function unregisterSidebarWcId(wcId: number): void {
  sidebarWcIdRegistry.delete(wcId)
}

export function getSidebarTargetByWcId(wcId: number): KbSlotId | undefined {
  return sidebarWcIdRegistry.get(wcId)
}

/**
 * 「在侧边栏中提问」的槽位路由（纯 store 操作，不依赖任何 AI 实例挂载）。
 *
 * 必须挂在 WorkbenchPage 级单例订阅：消费端若在 AI 类型实例内，
 * 槽位从未使用过 ai 类型的窗口期（迁移用户导图开局/用户直接切走类型）
 * 将没有任何监听者，右键提问静默死路（独立审核 P1-3）。
 *
 * 转发规则：来源为 AI 槽位时优先投给「另一个」AI 槽位；没有则旁开/置换非来源槽位。
 * 外部来源走 focusSlotType 标准四规则。
 */
export function routeAskSidebarToSlot({ text, wcId }: { text: string; wcId: number }): void {
  if (!text.trim()) return
  const workbench = useWorkbenchStore.getState()
  const sourceTarget = getSidebarTargetByWcId(wcId)

  let targetSlot: KbSlotId | null = null
  if (sourceTarget) {
    // 来源是 AI 槽位：优先投给另一个已存在的 AI 槽位
    targetSlot =
      workbench.sidebarSlots.find((s) => s.type === 'ai' && s.id !== sourceTarget)?.id ?? null
    if (!targetSlot) {
      if (workbench.sidebarSlots.length < 2) {
        targetSlot = useWorkbenchStore.getState().addSidebarSlot('ai')
      } else {
        // 双槽已满且无第二 AI 槽位：置换「非来源」槽位为 AI（保活可切回），
        // 与 focusSlotType 双满替换语义一致，但刻意避开来源槽位。
        const otherSlot = workbench.sidebarSlots.find((s) => s.id !== sourceTarget)
        if (otherSlot) {
          useWorkbenchStore.getState().setSlotType(otherSlot.id, 'ai')
          targetSlot = otherSlot.id
        }
      }
    }
  } else {
    // 外部来源（编辑器划词/图片等）：标准四规则路由
    targetSlot = useWorkbenchStore.getState().focusSlotType('ai')
  }
  if (!targetSlot) return

  // 目标槽位可能刚被创建/切换，实例尚未挂载绑定监听：让出一个宏任务再派发
  window.setTimeout(() => {
    window.dispatchEvent(new CustomEvent('workbench:insert-prompt', {
      detail: { prompt: text, target: targetSlot }
    }))
  }, 0)
}
