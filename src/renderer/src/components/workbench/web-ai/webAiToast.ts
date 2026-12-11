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
    ? 'bg-white/90 border border-green-200 text-green-700 dark:bg-gray-800/95 dark:border-emerald-500/30 dark:text-emerald-300'
    : type === 'error'
    ? 'bg-white/90 border border-red-200 text-red-700 dark:bg-gray-800/95 dark:border-rose-500/30 dark:text-rose-300'
    : 'bg-white/90 border border-blue-200 text-blue-700 dark:bg-gray-800/95 dark:border-blue-500/30 dark:text-blue-300'
}

export function webAiToastIconName(type: WebAiToastType): string {
  return type === 'success' ? 'check_circle' : type === 'error' ? 'error' : 'info'
}

export function webAiToastIconClass(type: WebAiToastType): string {
  return type === 'success'
    ? 'text-green-500'
    : type === 'error'
    ? 'text-red-500'
    : 'text-blue-500'
}
