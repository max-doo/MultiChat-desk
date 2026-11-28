/**
 * 总结面板相关的类型定义
 */

// 助手消息的单个版本
export interface MessageVersion {
  content: string
  reasoningContent?: string  // 思考内容
  timestamp: number
  modelId: string      // 生成该版本的模型 ID
  modelName: string    // 生成该版本的模型名称
}

// 对话消息类型
export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  reasoningContent?: string  // 思考内容
  timestamp: number
  modeName?: string  // 用户消息时记录选择的模式名称
  // 助手消息支持多版本
  versions?: MessageVersion[]
  currentVersionIndex?: number
}

// SummaryPanel 组件的 Props
export interface SummaryPanelProps {
  selectedModels: string[]
  modelResponses: Record<string, string>
  /** 自由工作台按 paneId 键采集时附带的展示元数据（同模型多开消歧），键与 modelResponses 对齐 */
  paneMeta?: Record<string, { modelId: string; displayLabel: string }>
  restoreHistoryData?: {
    historyId?: string
    messages: ChatMessage[]
    selectedModels: string[]
    modelResponses: Record<string, string>
    summarySource?: 'api' | 'webview'
    webviewPlatformId?: string
    webviewUrl?: string
  } | null
  /** 总结页是否处于前台（用于休眠调度，决策 R3） */
  isActive?: boolean
  /** 预选的总结模板 id；仅首次挂载时生效，用于辩论→总结自动选 '5' */
  presetSummaryMode?: string
}
