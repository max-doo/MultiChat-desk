import { getAgentSessionStore, type AgentInstanceKey } from '../../store/agentSessionStore'
import { useWorkbenchStore } from '../../store/workbenchStore'
import { kbAgentKeyOfPanel } from './kbPanelKeys'
import { formatCompanionQuote } from './shared/companion'

/**
 * 把选区追加到常规工作台 Agent 草稿，并激活副侧边栏中的目标面板。
 * routeKbPanel 在没有实例时会创建副栏 Agent；这里只写草稿，不自动发送。
 */
export function sendSelectionToWorkbenchAgent(text: string): boolean {
  const payload = text.trim()
  if (!payload) return false
  const workbench = useWorkbenchStore.getState()
  const panelId = workbench.routeKbPanel('agent')
  if (!panelId) return false
  const panel = useWorkbenchStore.getState().kbPanels[panelId]
  if (!panel || panel.kind !== 'agent') return false
  getAgentSessionStore(kbAgentKeyOfPanel(panel) as AgentInstanceKey)
    .getState()
    .appendPromptText(formatCompanionQuote(payload))

  const focus = (attempt: number): void => {
    window.requestAnimationFrame(() => {
      const host = document.querySelector(`[data-kb-panel="${panelId}"]`)
      const textarea = host?.querySelector('textarea')
      if (textarea instanceof HTMLTextAreaElement) {
        textarea.focus()
        textarea.setSelectionRange(textarea.value.length, textarea.value.length)
      } else if (attempt < 8) {
        window.setTimeout(() => focus(attempt + 1), 50)
      }
    })
  }
  focus(0)
  return true
}
