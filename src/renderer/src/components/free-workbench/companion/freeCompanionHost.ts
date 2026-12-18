// 自由工作台伴读宿主适配器
//
// 把 CompanionHost 契约接到 freeWorkbenchStore / appStore / agentSessionStore：
// 伴读目标来自自由布局，注入目标是自由面板的 webview 输入框或 Agent composer，
// 统一发送栏是自由工作台底栏。共享组件（workbench/shared）不直连这些 store。
import { useMemo } from 'react'
import { useAppStore } from '../../../store/appStore'
import { getAgentSessionStore } from '../../../store/agentSessionStore'
import { useFreeWorkbenchStore, selectOrderedPanes } from '../../../store/freeWorkbenchStore'
import { FREE_MAX_PANES, type FreePaneState } from '../../../../../shared/types/freeWorkbench'
import {
  formatCompanionQuote,
  type CompanionHost,
  type CompanionInjectResult,
  type CompanionMode,
  type CompanionTarget
} from '../../workbench/shared/companion'

/** 收集布局内全部 AI / Agent 伴读目标（含同模型序号消歧），按布局树序 */
export function collectCompanionTargets(panes: Record<string, FreePaneState>): CompanionTarget[] {
  const ordered = selectOrderedPanes({ layout: useFreeWorkbenchStore.getState().layout, panes })
  const models = useAppStore.getState().models
  const raw = ordered.filter((p) => p.type === 'ai' || p.type === 'agent')
  const baseLabels = raw.map((p) =>
    p.type === 'agent'
      ? '本地 Agent'
      : models.find((m) => m.id === (p as { modelId?: string }).modelId)?.name ||
        (p as { modelId?: string }).modelId ||
        'AI'
  )
  const totals = new Map<string, number>()
  for (const label of baseLabels) totals.set(label, (totals.get(label) ?? 0) + 1)
  const seen = new Map<string, number>()
  return raw.map((pane, idx) => {
    const base = baseLabels[idx]
    const ordinal = (seen.get(base) ?? 0) + 1
    seen.set(base, ordinal)
    const label = (totals.get(base) ?? 0) > 1 ? `${base} #${ordinal}` : base
    if (pane.type === 'agent') {
      const vaultName = pane.vaultPath
        ? pane.vaultPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || pane.vaultPath
        : '未绑定'
      return {
        paneId: pane.id,
        kind: 'agent' as const,
        label,
        sublabel: `工作空间: ${vaultName}`
      }
    }
    const modelId = pane.type === 'ai' ? pane.modelId : ''
    const model = models.find((m) => m.id === modelId)
    return {
      paneId: pane.id,
      kind: 'ai' as const,
      label,
      sublabel: '网页 AI',
      modelId,
      logo: model?.logo
    }
  })
}

/** 面板短暂高亮闪烁（复用 store.hoveredPaneId 联动 ring，约 1s） */
export function flashTargetPane(paneId: string): void {
  const store = useFreeWorkbenchStore.getState()
  store.setHoveredPane(paneId)
  window.setTimeout(() => {
    if (useFreeWorkbenchStore.getState().hoveredPaneId === paneId) {
      useFreeWorkbenchStore.getState().setHoveredPane(null)
    }
  }, 950)
}

/** 注入到指定 AI / Agent 面板输入框并聚焦（绝不自动发送） */
export async function injectIntoPane(
  paneId: string,
  text: string,
  mode: CompanionMode = 'raw'
): Promise<CompanionInjectResult> {
  const payload = formatCompanionQuote(text, mode)
  const pane = useFreeWorkbenchStore.getState().panes[paneId]
  if (!pane) return { success: false, error: '目标面板不存在' }

  if (pane.type === 'agent') {
    try {
      getAgentSessionStore(paneId).getState().appendPromptText(payload)
    } catch (error) {
      return { success: false, error: String(error) }
    }
    flashTargetPane(paneId)
    window.requestAnimationFrame(() => {
      const host = document.querySelector(`[data-free-pane="${paneId}"]`)
      const textarea = host?.querySelector('textarea')
      if (textarea instanceof HTMLTextAreaElement) {
        textarea.focus()
        const end = textarea.value.length
        textarea.setSelectionRange(end, end)
      }
    })
    return { success: true }
  }

  if (pane.type !== 'ai') return { success: false, error: '目标面板不支持注入' }
  const ref = useAppStore.getState().webviewRefs.get(paneId)
  if (!ref) return { success: false, error: '该面板尚未加载完成' }
  try {
    const result = await ref.insertText(payload)
    if (!result.success) return { success: false, error: result.error || '注入输入框失败' }
  } catch (error) {
    return { success: false, error: String(error) }
  }
  flashTargetPane(paneId)
  window.requestAnimationFrame(() => {
    try {
      ref.getWebview()?.focus()
    } catch {
      // webview 已销毁时静默
    }
  })
  return { success: true }
}

/** 创建 Agent 面板并注入引用草稿；优先复用空槽位，满载时不替换现有面板。 */
export function addAgentPaneAndInject(text: string): CompanionInjectResult {
  const cleanText = text.trim()
  if (!cleanText) return { success: false, error: '没有可发送的选中内容' }

  const initial = useFreeWorkbenchStore.getState()
  const ordered = selectOrderedPanes(initial)
  const emptyPane = ordered.find((pane) => pane.type === 'empty')
  let paneId: string | null = null

  if (emptyPane) {
    initial.initPaneType(emptyPane.id, 'agent')
    initial.setFocusedPane(emptyPane.id)
    paneId = emptyPane.id
  } else if (ordered.length < FREE_MAX_PANES) {
    const previousIds = new Set(ordered.map((pane) => pane.id))
    initial.addPane('agent')
    const created = selectOrderedPanes(useFreeWorkbenchStore.getState()).find(
      (pane) => !previousIds.has(pane.id) && pane.type === 'agent'
    )
    paneId = created?.id ?? null
  }

  if (!paneId) return { success: false, error: '布局已满，无法新建 Agent 面板' }
  const pane = useFreeWorkbenchStore.getState().panes[paneId]
  if (!pane || pane.type !== 'agent') return { success: false, error: 'Agent 面板创建失败' }

  getAgentSessionStore(paneId).getState().appendPromptText(formatCompanionQuote(cleanText))
  flashTargetPane(paneId)

  const focusComposer = (attempt: number): void => {
    window.requestAnimationFrame(() => {
      const host = document.querySelector(`[data-free-pane="${paneId}"]`)
      const textarea = host?.querySelector('textarea')
      if (textarea instanceof HTMLTextAreaElement) {
        textarea.focus()
        textarea.setSelectionRange(textarea.value.length, textarea.value.length)
      } else if (attempt < 8) {
        window.setTimeout(() => focusComposer(attempt + 1), 50)
      }
    })
  }
  focusComposer(0)
  return { success: true }
}

/** 优先使用当前聚焦的 Agent，否则使用布局中的第一个 Agent。 */
export function sendToAgent(text: string): CompanionInjectResult {
  const state = useFreeWorkbenchStore.getState()
  const targets = collectCompanionTargets(state.panes).filter((target) => target.kind === 'agent')
  const targetId = getPreferredAgentTargetId()
  if (targets.length > 1 && !targetId) {
    return { success: false, error: '请选择一个 Agent 面板' }
  }
  const target = targets.find((item) => item.paneId === targetId)
  if (target) {
    void injectIntoPane(target.paneId, text, 'raw')
    return { success: true }
  }
  return addAgentPaneAndInject(text)
}

export function getPreferredAgentTargetId(): string | null {
  const state = useFreeWorkbenchStore.getState()
  const targets = collectCompanionTargets(state.panes).filter((target) => target.kind === 'agent')
  const focused = targets.find((target) => target.paneId === state.activeFocusedPaneId)
  if (focused) return focused.paneId
  return targets.length === 1 ? targets[0].paneId : null
}

/** 填入底部统一发送栏：自动展开折叠/关闭态并高亮边框，草稿追加不覆盖 */
export function injectIntoUnifiedBar(text: string, mode: CompanionMode = 'raw'): void {
  const payload = formatCompanionQuote(text, mode)
  const store = useFreeWorkbenchStore.getState()
  const current = store.unifiedDraft
  const nextDraft = current ? `${current.trimEnd()}\n${payload}` : payload
  // 折叠/关闭态自动展开；flash 标记由统一发送栏渲染消费（高亮描边）
  store.setUnifiedBarVisible(true)
  store.setUnifiedBarCollapsed(false)
  store.setUnifiedDraft(nextDraft)
  store.setFlashUnifiedBar(true)
  window.setTimeout(() => {
    if (useFreeWorkbenchStore.getState().flashUnifiedBar) {
      useFreeWorkbenchStore.getState().setFlashUnifiedBar(false)
    }
  }, 1600)
  window.requestAnimationFrame(() => {
    const input = document.getElementById('free-unified-input')
    if (input instanceof HTMLTextAreaElement) {
      input.focus()
      const end = input.value.length
      input.setSelectionRange(end, end)
    }
  })
}

/**
 * 新建 AI 面板并注入草稿（webview 就绪后轮询注入，绝不自动发送）；布局已满返回 false。
 * payload 由调用方按入口语义决定（菜单=原文+换行，快捷动作=引号包装）。
 */
export function addAiPaneAndInject(payload: string): boolean {
  const store = useFreeWorkbenchStore.getState()
  if (Object.keys(store.panes).length >= FREE_MAX_PANES) return false
  const models = useAppStore.getState().models
  const preferred = models.find((m) => !m.hidden && m.enabled)?.id || models[0]?.id || 'chatgpt'
  const before = new Set(Object.keys(store.panes))
  store.addPane('ai')
  const after = useFreeWorkbenchStore.getState()
  const newPaneId = Object.keys(after.panes).find((id) => !before.has(id))
  if (!newPaneId) return true
  const pane = after.panes[newPaneId]
  if (pane?.type === 'ai') {
    after.setAiModel(newPaneId, preferred)
  }
  flashTargetPane(newPaneId)
  const tryInject = (attempt: number): void => {
    const ref = useAppStore.getState().webviewRefs.get(newPaneId)
    if (ref) {
      void ref.insertText(payload).catch(() => undefined)
      return
    }
    if (attempt < 20) window.setTimeout(() => tryInject(attempt + 1), 500)
  }
  window.setTimeout(() => tryInject(0), 300)
  return true
}

/**
 * 伴读快捷动作（气泡快捷按钮/右键菜单直选共用）：
 * - 0 目标：新建 AI 面板并注入草稿；
 * - 1 目标：直接注入该面板；
 * - ≥2 目标存在歧义：返回 'ambiguous'，由调用方展开伴读菜单让用户选目标；
 * - 布局已满无法新建时返回 'full'。
 * 全链路只写输入框/草稿，绝不自动发送。
 */
export function runCompanionQuickAction(
  text: string,
  mode: CompanionMode = 'raw'
): 'done' | 'ambiguous' | 'full' {
  const payload = text.trim()
  if (!payload) return 'done'
  const fwState = useFreeWorkbenchStore.getState()
  const targets = collectCompanionTargets(fwState.panes)
  if (targets.length === 1) {
    void injectIntoPane(targets[0].paneId, payload, mode)
    return 'done'
  }
  if (targets.length >= 2) return 'ambiguous'
  return addAiPaneAndInject(formatCompanionQuote(payload)) ? 'done' : 'full'
}

/** React 订阅版目标收集：panes 变更时重算，布局树序与序号消歧同命令式版本 */
function useCompanionTargets(): CompanionTarget[] {
  const panes = useFreeWorkbenchStore((s) => s.panes)
  const layout = useFreeWorkbenchStore((s) => s.layout)
  return useMemo(() => collectCompanionTargets(panes), [panes, layout])
}

export const freeCompanionHost: CompanionHost = {
  getTargets: () => collectCompanionTargets(useFreeWorkbenchStore.getState().panes),
  useTargets: useCompanionTargets,
  injectIntoPane,
  getPreferredAgentTargetId,
  sendToAgent,
  injectIntoUnifiedBar,
  flashTargetPane,
  setHoveredPane: (paneId) => useFreeWorkbenchStore.getState().setHoveredPane(paneId),
  addAiPaneAndInject,
  runQuickAction: runCompanionQuickAction
}
