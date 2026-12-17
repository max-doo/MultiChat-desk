// Web AI 侧边栏 toast 的纯显示逻辑：文案截断与状态（type → 容器样式/图标）映射。
// 不持有任何 React state，toast 的挂载/计时由宿主组件负责。

const TOAST_MESSAGE_MAX_CHARS = 64

/** 提示条只展示结论，超长错误详情放进控制台，避免撑满侧边栏。 */
export function truncateToastMessage(message: string): string {
  const normalized = message.replace(/\s+/g, ' ').trim()
  return normalized.length > TOAST_MESSAGE_MAX_CHARS
    ? `${normalized.slice(0, TOAST_MESSAGE_MAX_CHARS - 1)}…`
    : normalized
}

export type WebAiToastType = 'info' | 'success' | 'error'

export interface WebAiToastState {
  type: WebAiToastType
  message: string
}

export function webAiToastContainerClass(type: WebAiToastType): string {
  return type === 'success'
    ? 'bg-surface-panel border border-success/30 text-success'
    : type === 'error'
    ? 'bg-surface-panel border border-danger/30 text-danger'
    : 'bg-surface-panel border border-info/30 text-info'
}

export function webAiToastIconName(type: WebAiToastType): string {
  return type === 'success' ? 'check_circle' : type === 'error' ? 'error' : 'info'
}

export function webAiToastIconClass(type: WebAiToastType): string {
  return type === 'success'
    ? 'text-success'
    : type === 'error'
    ? 'text-danger'
    : 'text-primary'
}
