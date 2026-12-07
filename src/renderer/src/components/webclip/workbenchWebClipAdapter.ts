// 文档工作台剪藏适配器：目标为侧边栏面板实例中的网页 AI / Agent。
//
// - ai 面板：走工作台统一的 requestSendFileToAi 管线（面板 webview 的
//   uploadFilesToCurrentModel，TXT 在平台输入区待命，用户自己发出）；
// - agent 面板：mentionFile 把 TXT 作为 @ 引用放进 Agent 输入框
//   （会话键由实例身份派生，迁移面板继承 'ai'/'ai2' 老键，新建为 kb-panel-{id}）；
// - 零目标：沿用工作台自动入口语义——requestSendFileToAi 无 target 时经
//   面板路由矩阵定位/创建 AI 面板投递（主栏零打扰），与文件树「发送到 AI」同一条路由。

import { useWorkbenchStore } from '../../store/workbenchStore'
import { useAppStore } from '../../store/appStore'
import { getAgentSessionStore } from '../../store/agentSessionStore'
import { computeFreeDisplayLabels } from '../../../../shared/utils/freeUnifiedHistory'
import { kbAgentKeyOfPanel } from '../workbench/kbPanelKeys'
import { requestSendFileToAi } from '../workbench/workbenchAiEvents'
import type { WebClipAdapter, WebClipNotify, WebClipTarget } from './useWebClipController'
import type { WebClipCaptureData } from '../../../../shared/types/webclip'

function computeTargets(): WebClipTarget[] {
  const workbench = useWorkbenchStore.getState()
  const models = useAppStore.getState().models
  const panels = Object.values(workbench.kbPanels).filter(
    (p) => p.kind === 'ai' || p.kind === 'agent'
  )
  const aiPanels = panels.filter((p) => p.kind === 'ai')
  const labels = computeFreeDisplayLabels(
    aiPanels.map((panel) => ({
      paneId: panel.id,
      baseLabel: (panel.platform && models.find((m) => m.id === panel.platform)?.name) || 'AI'
    }))
  )
  const out: WebClipTarget[] = []
  for (const panel of panels) {
    if (panel.kind === 'ai') {
      out.push({ id: panel.id, kind: 'ai', label: labels.get(panel.id) || 'AI' })
    } else {
      out.push({ id: panel.id, kind: 'agent', label: 'Agent' })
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
    const panel = useWorkbenchStore.getState().kbPanels[target.id]
    if (!panel) return
    const store = getAgentSessionStore(kbAgentKeyOfPanel(panel) as never).getState()
    store.mentionFile(clip.txtPath)
    const warnSuffix = clip.warnings.length ? `（${clip.warnings[0]}）` : ''
    notify('success', `已引用网页正文到 ${target.label}${warnSuffix}`)
    return
  }
  // ai 面板：事件路由到指定实例，面板 webview 侧排队上传（上传失败由面板自身提示）。
  requestSendFileToAi({
    filePath: clip.txtPath,
    fileName: clip.fileName,
    size: clip.markdown.length,
    target: target.id
  })
  const warnSuffix = clip.warnings.length ? `（${clip.warnings[0]}）` : ''
  notify('success', `已上传到 ${target.label} 输入区${warnSuffix}`)
}

function deliverAuto(clip: WebClipCaptureData, notify: WebClipNotify): void {
  // 无 AI/Agent 面板（侧边栏关闭或没有实例）：不指定 target，
  // 自动入口经面板路由矩阵定位/创建 AI 面板后投递（主栏零打扰）。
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
