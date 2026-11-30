// 自由工作台 AI 伴读注入器（文档 2.6）
// 全链路严禁自动发送：所有注入只写入目标输入框/草稿并聚焦，发送永远由用户手动触发。
//
// 目标分两类：
// - ai（网页 AI）：经 appStore.webviewRefs[paneId] 的 insertText 注入输入框，
//   再经 webview 元素 focus() 把输入焦点交给面板；
// - agent（本地 Agent）：经 getAgentSessionStore(paneId).appendPromptText 追加草稿，
//   随后聚焦该面板 DOM 内的 composer textarea。
import { useAppStore } from '../../store/appStore'
import { getAgentSessionStore } from '../../store/agentSessionStore'
import {
  useFreeWorkbenchStore,
  selectOrderedPanes
} from '../../store/freeWorkbenchStore'
import { FREE_MAX_PANES, type FreePaneState } from '../../../../shared/types/freeWorkbench'

export type CompanionMode = 'raw' | 'explain' | 'summarize' | 'polish'

/** 伴读文本包装：与原型 formatCompanionQuote 语义一致（不自动发送的提问草稿） */
export function formatCompanionQuote(text: string, mode: CompanionMode = 'raw'): string {
  const clean = text.trim()
  if (mode === 'explain') return `请结合上下文，通俗清晰地解释以下内容：\n\n「${clean}」`
  if (mode === 'summarize') return `请提取以下内容的核心要点：\n\n「${clean}」`
  // polish 为块菜单 AI 区扩展项（选区伴读无此入口）：与 legacy 润色指令同语义、引号形态统一为「」
  if (mode === 'polish') return `请对以下内容进行润色，优化行文逻辑：\n\n「${clean}」`
  return `「${clean}」\n`
}

export interface CompanionTarget {
  paneId: string
  kind: 'ai' | 'agent'
  /** 展示名（同模型多开带 # 序号，与统一发送栏芯片同源） */
  label: string
  sublabel: string
  modelId?: string
  logo?: string
}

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
      sublabel: '网页对话 AI',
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
): Promise<{ success: boolean; error?: string }> {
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
 * 伴读快捷动作共享入口（气泡快捷按钮/右键菜单直选共用）：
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

  if (Object.keys(fwState.panes).length >= FREE_MAX_PANES) return 'full'
  const models = useAppStore.getState().models
  const preferred = models.find((m) => !m.hidden && m.enabled)?.id || models[0]?.id || 'chatgpt'
  const before = new Set(Object.keys(fwState.panes))
  fwState.addPane('ai')
  const after = useFreeWorkbenchStore.getState()
  const newPaneId = Object.keys(after.panes).find((id) => !before.has(id))
  if (!newPaneId) return 'done'
  after.setAiModel(newPaneId, preferred)
  flashTargetPane(newPaneId)
  // webview 尚未就绪：轮询等待 ref 注册后注入草稿（不自动发送）
  const tryInject = (attempt: number): void => {
    const ref = useAppStore.getState().webviewRefs.get(newPaneId)
    if (ref) {
      void ref.insertText(formatCompanionQuote(payload)).catch(() => undefined)
      return
    }
    if (attempt < 20) window.setTimeout(() => tryInject(attempt + 1), 500)
  }
  window.setTimeout(() => tryInject(0), 300)
  return 'done'
}
