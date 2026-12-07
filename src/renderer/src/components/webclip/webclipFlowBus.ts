// 右键剪藏流程的事件契约：独立小模块，切断 CustomContextMenu ↔ WebClipContextFlow
// 之间的组件依赖环（CustomContextMenu 被 AgentCard 链上的图片组件反向引用）。

export const WEBCLIP_START_FLOW_EVENT = 'webclip:start-flow'

export interface WebClipStartFlowDetail {
  action: 'send' | 'note'
  url: string
  x: number
  y: number
}
