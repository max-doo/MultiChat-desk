// 面板实例销毁的统一入口（主/副双栏 redesign）
//
// 「关闭」是销毁语义，所有路径（主栏 ×、dock 右键关闭）必须经本函数：
// - terminal：实时进程树查询裁决，有存活子进程弹确认框列清单，空闲直通；
// - agent：生成中/待批准弹确认，区分「后台运行后关闭」与「中断并关闭」——
//   会话实体由主进程持有，销毁面板只是释放渲染订阅，不必然中断任务；
// - 其余类型直接销毁。
// 确认通过或无需确认后统一走 disposePanel（其内部再经 disposer 注册表做资源收口）。
import { useWorkbenchStore, type KbPanelInstance } from '../../store/workbenchStore'
import { getAgentSessionStore } from '../../store/agentSessionStore'
import { kbAgentKeyOfPanel } from './kbPanelKeys'
import { confirmTerminalKill, confirmPanelClose, type KbPanelCloseDecision } from './kbTerminalCloseConfirm'
import { dropGovernorHibernatedMark } from '../../services/webviewResourceGovernor'
import { useAppStore } from '../../store/appStore'
import { kbBrowserPaneKey } from './panels/browser/kbBrowserPanelStore'

/** 销毁前的类型守卫裁决。'cancel' 表示不放行销毁。 */
async function confirmDispose(panel: KbPanelInstance): Promise<KbPanelCloseDecision> {
  const state = useWorkbenchStore.getState()
  if (panel.kind === 'terminal') {
    const sessionIds = (state.panelTerminal[panel.id]?.tabs ?? [])
      .map((t) => t.sessionId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    return (await confirmTerminalKill(sessionIds, '终端面板')) ? 'interrupt' : 'cancel'
  }
  if (panel.kind === 'agent') {
    const key = kbAgentKeyOfPanel(panel)
    const agentState = getAgentSessionStore(key as never).getState()
    const running = agentState.isRunning === true
    const awaitingApproval = agentState.pendingApprovals.length > 0
    if (!running && !awaitingApproval) return 'interrupt'
    return confirmPanelClose({
      title: '关闭 Agent 面板？',
      body: running
        ? '关闭面板不会中断任务，Agent 会继续在后台运行，完成后可在历史记录中查看。'
        : '该会话正在等待你的确认。关闭面板后任务会保持等待，可在历史记录中重新打开处理。',
      icon: 'smart_toy',
      confirmLabel: running ? '中断并关闭' : '放弃并关闭',
      backgroundLabel: running ? '后台运行' : '保留会话',
      confirmTone: 'ghost-danger'
    })
  }
  return 'interrupt'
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
  const decision = await confirmDispose(panel)
  if (decision === 'cancel') return
  // 实时复核：确认等待期间面板可能已被其他路径销毁
  if (!useWorkbenchStore.getState().kbPanels[panelId]) return

  // 「中断并关闭」必须先把中断意图送达主进程：仅销毁渲染实例不会停止生成。
  if (panel.kind === 'agent' && decision === 'interrupt') {
    await getAgentSessionStore(kbAgentKeyOfPanel(panel) as never).getState().abortForClose()
  }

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
