// 面板实例销毁的统一入口（主/副双栏 redesign）
//
// 「关闭」是销毁语义，所有路径（主栏 ×、dock 右键关闭）必须经本函数：
// - terminal：实时进程树查询裁决，有存活子进程弹确认框列清单，空闲直通；
// - agent：生成中/待批准弹挽留确认（会话持久化可恢复，但生成流中断是可感知损失）；
// - 其余类型直接销毁。
// 确认通过或无需确认后统一走 disposePanel（其内部再经 disposer 注册表做资源收口）。
import { useWorkbenchStore, type KbPanelInstance } from '../../store/workbenchStore'
import { getAgentSessionStore } from '../../store/agentSessionStore'
import { kbAgentKeyOfPanel } from './kbPanelKeys'
import { confirmTerminalKill, confirmPanelDiscard } from './kbTerminalCloseConfirm'
import { dropGovernorHibernatedMark } from '../../services/webviewResourceGovernor'
import { useAppStore } from '../../store/appStore'
import { kbBrowserPaneKey } from './kbBrowserPanelStore'

/** 销毁前的类型守卫裁决。返回 true 表示放行销毁。 */
async function confirmDispose(panel: KbPanelInstance): Promise<boolean> {
  const state = useWorkbenchStore.getState()
  if (panel.kind === 'terminal') {
    const sessionIds = (state.panelTerminal[panel.id]?.tabs ?? [])
      .map((t) => t.sessionId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    return confirmTerminalKill(sessionIds, '终端面板')
  }
  if (panel.kind === 'agent') {
    const key = kbAgentKeyOfPanel(panel)
    const agentState = getAgentSessionStore(key as never).getState()
    const busy = agentState.isRunning === true || agentState.pendingApprovals.length > 0
    if (!busy) return true
    return confirmPanelDiscard({
      title: '关闭 Agent 面板？',
      body: '该会话正在生成回复，关闭面板会中断当前生成（会话记录保留，可稍后继续）。',
      icon: 'smart_toy',
      confirmLabel: '中断并关闭'
    })
  }
  return true
}

/**
 * 请求销毁面板实例：先经类型守卫确认，再放行 disposePanel。
 * 浏览器/AI 的 governor 记账清理在这里统一补齐（键随实例消亡失去意义，
 * 只进不出会让 LRU/强休表随开关面板长期累积）；webview DOM 摘除由组件
 * unmount 兜底（disposePanel 删除切片后 React 自然卸载，渲染进程随之回收）。
 */
export async function requestDisposePanel(panelId: string): Promise<void> {
  const state = useWorkbenchStore.getState()
  const panel = state.kbPanels[panelId]
  if (!panel) return
  const proceed = await confirmDispose(panel)
  if (!proceed) return
  // 实时复核：确认等待期间面板可能已被其他路径销毁
  if (!useWorkbenchStore.getState().kbPanels[panelId]) return

  if (panel.kind === 'browser') {
    const paneKey = kbBrowserPaneKey(panelId)
    dropGovernorHibernatedMark(paneKey)
    const times = useAppStore.getState().activeWebviewTimes
    for (const key of [...times.keys()]) {
      if (key === paneKey || key.startsWith(`${paneKey}::`)) times.delete(key)
    }
  } else if (panel.kind === 'ai') {
    for (const key of Array.from(useAppStore.getState().activeWebviewTimes.keys())) {
      if (key === `kb-panel-${panelId}` || key.startsWith(`kb-panel-${panelId}-`)) {
        useAppStore.getState().activeWebviewTimes.delete(key)
      }
    }
  }
  useWorkbenchStore.getState().disposePanel(panelId)
}
