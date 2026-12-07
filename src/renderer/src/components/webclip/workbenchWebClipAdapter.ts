// 文档工作台剪藏适配器：目标为侧边栏槽位中的网页 AI / Agent。
//
// - ai 槽位：走工作台统一的 requestSendFileToAi 管线（槽位 webview 的
//   uploadFilesToCurrentModel，TXT 在平台输入区待命，用户自己发出）；
// - agent 槽位：mentionFile 把 TXT 作为 @ 引用放进 Agent 输入框
//   （槽位会话键沿用历史 'ai'/'ai2'，见 kbAgentInstanceKey）；
// - 零目标：沿用工作台自动入口语义——requestSendFileToAi 无 target 时经
//   focusSlotType 定位/创建 AI 槽位投递，与文件树「发送到 AI」同一条路由。

import { useWorkbenchStore } from '../../store/workbenchStore'
import { useAppStore } from '../../store/appStore'
import { getAgentSessionStore } from '../../store/agentSessionStore'
import { computeFreeDisplayLabels } from '../../../../shared/utils/freeUnifiedHistory'
import { kbAgentInstanceKey } from '../workbench/KbAgentSlotContent'
import { requestSendFileToAi } from '../workbench/workbenchAiEvents'
import type { WebClipAdapter, WebClipNotify, WebClipTarget } from './useWebClipController'
import type { WebClipCaptureData } from '../../../../shared/types/webclip'

function computeTargets(): WebClipTarget[] {
  const workbench = useWorkbenchStore.getState()
  const models = useAppStore.getState().models
  const aiSlots = workbench.sidebarSlots.filter((slot) => slot.type === 'ai')
  const labels = computeFreeDisplayLabels(
    aiSlots.map((slot) => {
      const modelId = workbench.slotAiModel[slot.id]
      return {
        paneId: slot.id,
        baseLabel: (modelId && models.find((m) => m.id === modelId)?.name) || 'AI'
      }
    })
  )
  const out: WebClipTarget[] = []
  for (const slot of workbench.sidebarSlots) {
    if (slot.type === 'ai') {
      out.push({ id: slot.id, kind: 'ai', label: labels.get(slot.id) || 'AI' })
    } else if (slot.type === 'agent') {
      out.push({ id: slot.id, kind: 'agent', label: 'Agent' })
    }
  }
  return out
}

function deliver(
  clip: WebClipCaptureData,
  target: WebClipTarget,
  notify: WebClipNotify
): void {
  if (target.kind === 'agent') {
    const store = getAgentSessionStore(kbAgentInstanceKey(target.id as 'slot1' | 'slot2')).getState()
    store.mentionFile(clip.txtPath)
    const warnSuffix = clip.warnings.length ? `（${clip.warnings[0]}）` : ''
    notify('success', `已引用网页正文到 ${target.label}${warnSuffix}`)
    return
  }
  // ai 槽位：事件路由到指定槽位，槽位 webview 侧排队上传（上传失败由侧边栏自身提示）。
  requestSendFileToAi({
    filePath: clip.txtPath,
    fileName: clip.fileName,
    size: clip.markdown.length,
    target: target.id as 'slot1' | 'slot2'
  })
  const warnSuffix = clip.warnings.length ? `（${clip.warnings[0]}）` : ''
  notify('success', `已上传到 ${target.label} 输入区${warnSuffix}`)
}

function deliverAuto(clip: WebClipCaptureData, notify: WebClipNotify): void {
  // 无 AI/Agent 槽位（侧边栏关闭或槽位被换成浏览器/导图/终端）：
  // 不指定 target，自动入口经 focusSlotType 定位/创建 AI 槽位后投递。
  requestSendFileToAi({
    filePath: clip.txtPath,
    fileName: clip.fileName,
    size: clip.markdown.length
  })
  const warnSuffix = clip.warnings.length ? `（${clip.warnings[0]}）` : ''
  notify('success', `已上传到 AI 输入区${warnSuffix}`)
}

export const workbenchWebClipAdapter: WebClipAdapter = {
  computeTargets,
  deliver,
  deliverAuto
}
