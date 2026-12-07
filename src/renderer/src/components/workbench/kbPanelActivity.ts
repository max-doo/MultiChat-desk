// 面板后台活动态聚合（主/副双栏 redesign）：dock 活动点与主栏 chrome 后台标记的数据源。
//
// 两类活动（dev-plan「交互规则」）：
// - terminal：有存活子进程 → 稳定绿点。数据来自 terminal:getProcessTree
//   低频轮询（15s，仅终端实例存在时，全部会话合并单次查询），onExit 即时重查；
//   轮询快速位只用于展示，绝不参与关闭决策（关闭永远实时查询）。
// - agent：会话生成中/待批准 → 呼吸绿点。数据来自各实例 AgentSessionStore 的
//   状态直读（KbAgentActivityProbe 挂载于面板包装内，随实例挂载即开始上报）。
import { useEffect } from 'react'
import { create, useStore } from 'zustand'
import { useWorkbenchStore } from '../../store/workbenchStore'
import { getAgentSessionStore, type AgentSessionState } from '../../store/agentSessionStore'
import { kbAgentKeyOfPanel } from './kbPanelKeys'

interface KbPanelActivityState {
  /** panelId → 是否有后台活动（终端进程/Agent 生成中） */
  active: Record<string, boolean>
  setActive: (panelId: string, active: boolean) => void
  prune: (validPanelIds: string[]) => void
}

export const useKbPanelActivityStore = create<KbPanelActivityState>((set) => ({
  active: {},
  setActive: (panelId, active) =>
    set((s) => {
      const current = s.active[panelId] === true
      if (current === active) return s
      const next = { ...s.active }
      if (active) next[panelId] = true
      else delete next[panelId]
      return { active: next }
    }),
  prune: (validPanelIds) =>
    set((s) => {
      const valid = new Set(validPanelIds)
      const keys = Object.keys(s.active)
      if (keys.every((k) => valid.has(k))) return s
      const next: Record<string, boolean> = {}
      for (const k of keys) {
        if (valid.has(k)) next[k] = s.active[k]
      }
      return { active: next }
    })
}))

export function useKbPanelActivity(panelId: string): boolean {
  return useKbPanelActivityStore((s) => s.active[panelId] === true)
}

/** 判定 Agent 实例是否「生成中/待批准」（呼吸点语义） */
function agentIsBusy(state: AgentSessionState): boolean {
  return state.isRunning === true || state.pendingApprovals.length > 0
}

/**
 * Agent 面板的活动探针：挂在面板包装内，useStore 精确订阅实例 store。
 * 实例销毁时 disposer 释放 store，本组件同步卸载，活动键由 prune 兜底清理。
 */
export function KbAgentActivityProbe({
  panelId,
  agentSessionKey
}: {
  panelId: string
  agentSessionKey?: string
}): null {
  const key = agentSessionKey ?? `kb-panel-${panelId}`
  const busy = useStore(getAgentSessionStore(key as never), agentIsBusy)
  useEffect(() => {
    useKbPanelActivityStore.getState().setActive(panelId, busy)
  }, [panelId, busy])
  return null
}

const TERMINAL_ACTIVITY_POLL_MS = 15_000

/**
 * 终端面板活动轮询（全局单例，挂在侧边栏容器内）：
 * 仅终端实例存在时启动；全部会话合并单次批量查询（主进程一次全表建树）。
 * onExit 事件即时触发重查——进程退出后活动点立即熄灭，不等下一轮。
 */
export function KbTerminalActivityProbe(): null {
  const hasTerminalPanel = useWorkbenchStore((s) =>
    Object.values(s.kbPanels).some((p) => p.kind === 'terminal')
  )

  useEffect(() => {
    if (!hasTerminalPanel) return
    let cancelled = false

    const poll = async (): Promise<void> => {
      const state = useWorkbenchStore.getState()
      const terminalPanelIds = Object.values(state.kbPanels)
        .filter((p) => p.kind === 'terminal')
        .map((p) => p.id)
      // 收集全部会话 id（全部标签，不只活跃——后台标签的 dev server 同样算活动）
      const sessionIdsByPanel = new Map<string, string[]>()
      for (const panelId of terminalPanelIds) {
        const ids = (state.panelTerminal[panelId]?.tabs ?? [])
          .map((t) => t.sessionId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
        sessionIdsByPanel.set(panelId, ids)
      }
      const allIds = [...new Set([...sessionIdsByPanel.values()].flat())]
      if (allIds.length === 0) {
        if (!cancelled) {
          for (const panelId of terminalPanelIds) {
            useKbPanelActivityStore.getState().setActive(panelId, false)
          }
        }
        return
      }
      try {
        const res = await window.api.terminal.getProcessTree(allIds)
        if (cancelled || !res.success || !res.data) return
        for (const [panelId, ids] of sessionIdsByPanel) {
          const busy = ids.some((id) => (res.data?.[id]?.length ?? 0) > 0)
          useKbPanelActivityStore.getState().setActive(panelId, busy)
        }
      } catch {
        // 查询失败保持上一拍状态——活动点是展示位，宁可滞后不可闪烁
      }
    }

    void poll()
    const timer = setInterval(() => void poll(), TERMINAL_ACTIVITY_POLL_MS)
    const offExit = window.api.terminal.onExit(() => void poll())
    return () => {
      cancelled = true
      clearInterval(timer)
      offExit()
    }
  }, [hasTerminalPanel])

  return null
}

/** 容器级活动态维护：实例清单变化时清理已销毁实例的活动键 */
export function usePruneKbPanelActivity(): void {
  const panels = useWorkbenchStore((s) => s.kbPanels)
  useEffect(() => {
    useKbPanelActivityStore.getState().prune(Object.keys(panels))
  }, [panels])
}

export { kbAgentKeyOfPanel }
