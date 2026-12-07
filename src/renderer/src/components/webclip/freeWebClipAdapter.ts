// 自由工作台剪藏适配器：目标为布局内的 ai/agent 面板。
//
// - ai 面板：复用统一发送栏同一套 uploadFile 管线（TXT 在平台输入区待命，用户自己发出）；
// - agent 面板：用 mentionFile 把 TXT 作为 @ 引用放进输入框；
// - 零目标：提示（自由布局不替用户创建面板，与伴读菜单「新建并注入」的显式操作分野一致）。

import { useFreeWorkbenchStore } from '../../store/freeWorkbenchStore'
import { useAppStore } from '../../store/appStore'
import { getAgentSessionStore } from '../../store/agentSessionStore'
import { computeFreeDisplayLabels } from '../../../../shared/utils/freeUnifiedHistory'
import type { FreeAiPaneState } from '../../../../shared/types/freeWorkbench'
import type { WebClipAdapter, WebClipNotify, WebClipTarget } from './useWebClipController'
import type { WebClipCaptureData } from '../../../../shared/types/webclip'

function computeTargets(): WebClipTarget[] {
  const state = useFreeWorkbenchStore.getState()
  const models = useAppStore.getState().models
  const panes = Object.values(state.panes)
  const aiPanes = panes.filter((pane): pane is FreeAiPaneState => pane.type === 'ai')
  const labels = computeFreeDisplayLabels(
    aiPanes.map((pane) => ({
      paneId: pane.id,
      baseLabel: models.find((m) => m.id === pane.modelId)?.name || pane.modelId
    }))
  )
  const out: WebClipTarget[] = []
  for (const pane of panes) {
    if (pane.type === 'ai') {
      out.push({ id: pane.id, kind: 'ai', label: labels.get(pane.id) || pane.modelId })
    }
    if (pane.type === 'agent') {
      const detail = pane.vaultPath
        ? pane.vaultPath.split(/[/\\]/).filter(Boolean).pop()
        : undefined
      out.push({ id: pane.id, kind: 'agent', label: 'Agent', detail })
    }
  }
  return out
}

async function deliver(
  clip: WebClipCaptureData,
  target: WebClipTarget,
  notify: WebClipNotify
): Promise<void> {
  if (target.kind === 'agent') {
    // agent 面板：TXT 已在 webfetch 结果文件夹，直接 @ 引用绝对路径进输入框。
    const store = getAgentSessionStore(target.id).getState()
    store.mentionFile(clip.txtPath)
    const warnSuffix = clip.warnings.length ? `（${clip.warnings[0]}）` : ''
    notify('success', `已引用网页正文到 ${target.label}${warnSuffix}`)
    return
  }
  // ai 面板：复用统一发送栏同一套 uploadFile 管线（落点在平台输入区，用户自己发出）。
  const ref = useAppStore.getState().webviewRefs.get(target.id)
  if (!ref) {
    notify('error', `${target.label} 面板未就绪`)
    return
  }
  const result = await ref.uploadFile({
    filePath: clip.txtPath,
    fileName: clip.fileName,
    mimeType: 'text/plain',
    size: clip.markdown.length
  })
  if (!result.success) {
    notify('error', result.error || `上传到 ${target.label} 失败`)
    return
  }
  const warnSuffix = clip.warnings.length ? `（${clip.warnings[0]}）` : ''
  notify('success', `已上传到 ${target.label} 输入区${warnSuffix}`)
}

export const freeWebClipAdapter: WebClipAdapter = {
  computeTargets,
  deliver,
  zeroTargetMessage: '布局中没有 AI/Agent 面板'
}
