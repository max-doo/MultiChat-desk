/**
 * 快捷键展示文案的平台适配：macOS 用符号修饰键（⌘⇧⌥⌃），其他平台用 Ctrl/Shift/Alt。
 * 只负责"显示"，功能判定一律用事件上的 ctrlKey/metaKey，不要从这里反推行为。
 */

export function isMacPlatform(): boolean {
  return typeof window !== 'undefined' && window.api?.platform === 'darwin'
}

const MOD = (): string => (isMacPlatform() ? '⌘' : 'Ctrl+')
const SHIFT = (): string => (isMacPlatform() ? '⇧' : 'Shift+')
const ALT = (): string => (isMacPlatform() ? '⌥' : 'Alt+')

/** 撤销快捷键文案（mac 与 Win/Linux 键位相同，仅修饰键符号不同） */
export function undoShortcutLabel(): string {
  return isMacPlatform() ? '⌘Z' : 'Ctrl+Z'
}

/** 重做快捷键文案：mac 惯例 Cmd+Shift+Z，Win/Linux 惯例 Ctrl+Y（两者实现均兼容双键位） */
export function redoShortcutLabel(): string {
  return isMacPlatform() ? '⇧⌘Z' : 'Ctrl+Y'
}

/** 组合键文案：mod=Ctrl/Cmd，可叠加 shift/alt，key 为单字符（自动大写）或原样字符串 */
export function modShortcutLabel(key: string, options?: { shift?: boolean; alt?: boolean }): string {
  const suffix = key.length === 1 ? key.toUpperCase() : key
  if (isMacPlatform()) {
    return `${options?.alt ? ALT() : ''}${options?.shift ? SHIFT() : ''}${MOD()}${suffix}`
  }
  return `Ctrl+${options?.alt ? 'Alt+' : ''}${options?.shift ? 'Shift+' : ''}${suffix}`
}
