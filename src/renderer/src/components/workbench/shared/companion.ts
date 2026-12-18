// 跨工作台 AI 伴读的共享契约（类型、纯函数与宿主接口）
//
// 本文件不 import 任何 store：伴读菜单与注入动作需要的布局状态、面板创建、
// 输入框注入与统一发送栏能力，一律经 CompanionHost 由宿主注入。
// 自由工作台的实现见 free-workbench/companion/freeCompanionHost.ts。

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

export interface CompanionInjectResult {
  success: boolean
  error?: string
}

/**
 * 伴读宿主接口：菜单与注入链路的全部宿主能力。
 *
 * 全链路严禁自动发送：注入只写输入框/草稿并聚焦，发送永远由用户手动触发。
 */
export interface CompanionHost {
  /** 读取当前布局的伴读目标（命令式，供事件处理器与块菜单装配使用） */
  getTargets: () => CompanionTarget[]
  /** 订阅当前布局的伴读目标（React 语义，供菜单组件渲染使用） */
  useTargets: () => CompanionTarget[]
  /** 注入到指定 AI / Agent 面板输入框并聚焦（绝不自动发送） */
  injectIntoPane: (paneId: string, text: string, mode?: CompanionMode) => Promise<CompanionInjectResult>
  /** 当前聚焦 Agent 或唯一 Agent；多目标且没有聚焦 Agent 时返回 null */
  getPreferredAgentTargetId: () => string | null
  /** 发送到现有 Agent；没有 Agent 时创建 Agent 并注入草稿 */
  sendToAgent: (text: string) => CompanionInjectResult
  /** 填入底部统一发送栏：自动展开折叠/关闭态并高亮边框，草稿追加不覆盖 */
  injectIntoUnifiedBar: (text: string, mode?: CompanionMode) => void
  /** 面板短暂高亮闪烁（约 1s） */
  flashTargetPane: (paneId: string) => void
  /** 悬停联动高亮目标面板 */
  setHoveredPane: (paneId: string | null) => void
  /**
   * 0 目标时的「新建 AI 面板并注入草稿」；布局已满无法新建时返回 false。
   * payload 由宿主按入口语义决定：菜单入口注入原文 + 换行，快捷动作入口注入引号包装。
   */
  addAiPaneAndInject: (payload: string) => boolean
  /**
   * 伴读快捷动作（气泡快捷按钮/右键菜单直选共用）：
   * 0 目标新建面板并注入；1 目标直接注入；≥2 目标返回 'ambiguous' 由调用方展开菜单；布局已满返回 'full'。
   */
  runQuickAction: (text: string, mode?: CompanionMode) => 'done' | 'ambiguous' | 'full'
}
