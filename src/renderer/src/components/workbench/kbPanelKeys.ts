// 知识库侧边栏「面板实例」模型的键空间与身份工具（主/副双栏 redesign）
//
// 实例身份是全局一等对象：panelId 与位置（主栏/副栏）无关，
// 换位/收编/交换全部只是位置字段迁移，身份键永不变更——
// webviewInstanceId、Agent instanceKey、终端/浏览器 host 键全部由它派生，
// 保证「移动不重建」在数据层与渲染层同时成立。
import type { KbPanelInstance, KbPanelKind } from '../../store/workbenchStore'

/** AI 面板的 webviewInstanceId（WebviewCard DOM id；键变迁即休眠链断裂，见 dev-plan） */
export function kbAiWebviewInstanceId(
  panel: Pick<KbPanelInstance, 'id' | 'platform'>,
  modelId?: string
): string {
  // 面板内多平台保活挂载（还原槽位时代语义）：每个访问过的平台一张 WebviewCard，
  // DOM/引用键必须按 (panel, model) 粒度唯一，否则多卡互相顶替、休眠链断裂
  return `kb-panel-${panel.id}-${modelId ?? panel.platform ?? 'ai'}`
}

/** Agent 面板的会话实例键：迁移继承 'ai'/'ai2' 老键，新建实例用 kb-panel 键 */
export function kbAgentKeyOfPanel(panel: Pick<KbPanelInstance, 'id' | 'agentSessionKey'>): string {
  return panel.agentSessionKey ?? `kb-panel-${panel.id}`
}

/** 浏览器面板的 governor/host 键空间（替换旧 kb-browser-slotN） */
export function kbBrowserPanelKey(panelId: string): string {
  return `kb-panel-${panelId}`
}

/** 终端面板的 host 键空间（替换旧 kb-terminal-slotN） */
export function kbTerminalPanelKey(panelId: string): string {
  return `kb-panel-${panelId}`
}

/** 面板显示名（dock tooltip / 徽章 / 菜单共用） */
export function kbPanelLabel(panel: KbPanelInstance, opts?: { platformName?: string }): string {
  switch (panel.kind) {
    case 'ai':
      return opts?.platformName ?? '网页 AI'
    case 'agent':
      return 'Agent'
    case 'browser':
      return '浏览器'
    case 'terminal':
      return '终端'
    case 'mindmap':
      return '思维导图'
  }
}

/** 单例类型判定：browser/terminal/mindmap 全局至多一个实例 */
export function isSingletonKind(kind: KbPanelKind): boolean {
  return kind === 'browser' || kind === 'terminal' || kind === 'mindmap'
}

/** AI/Agent 类路由判定（路由矩阵的「零打扰」承诺只对该类成立） */
export function isChatKind(kind: KbPanelKind): boolean {
  return kind === 'ai' || kind === 'agent'
}
