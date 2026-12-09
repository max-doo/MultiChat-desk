// 浏览器面板快捷键匹配（纯函数，主进程 / guest preload / 渲染层三方共用）
// 设计来源：docs/workbench/browser-chrome-parity-dev-plan.md P0-1
//
// Chrome 把按键分两类：
// - 保留键（reserved）：浏览器独占，网页拿不到（Ctrl+T/W/Tab/1…9、F12 等），
//   由主进程 before-input-event 直接拦截；
// - 页面优先键（page-first）：先交给网页，网页 preventDefault 时浏览器不动作，
//   由 guest preload 捕获阶段监听 + 事件派发结束后按 defaultPrevented 判定转发；
// - host 焦点（地址栏/标签条）下没有网页参与，全部按键直接执行。
export type BrowserCommand =
  | { type: 'new-tab' }
  | { type: 'close-tab' }
  | { type: 'reopen-closed-tab' }
  // via 区分来源键：'tab' 为 Ctrl+Tab 族（编辑区沿用 MRU 切换），
  // 'page' 为 Ctrl+PgUp/PgDn（编辑区按方案不处理）；自由面板/侧边槽位不区分
  | { type: 'next-tab'; via?: 'tab' | 'page' }
  | { type: 'prev-tab'; via?: 'tab' | 'page' }
  | { type: 'select-tab'; index: number | 'last' }
  | { type: 'focus-address' }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload'; ignoreCache: boolean }
  | { type: 'toggle-devtools' }
  | { type: 'bookmark' }
  // host 专属命令：缩放与页内查找不进网页通道（webview 内缩放键有独立的
  // before-input-event 转发链，页内查找由既有 find 通道处理），
  // 仅宿主焦点下经 matchBrowserShortcut(…, 'host') 匹配产生
  | { type: 'zoom'; action: 'in' | 'out' | 'reset' }
  | { type: 'open-find' }

export interface BrowserShortcutInput {
  key: string
  code: string
  control: boolean
  meta: boolean
  alt: boolean
  shift: boolean
}

export type BrowserShortcutScope = 'reserved' | 'page-first' | 'host'

function isLetter(input: BrowserShortcutInput, letter: string, code: string): boolean {
  return input.key.toLowerCase() === letter || input.code === code
}

/** 方向键匹配：兼容 ArrowLeft 命名差异（个别平台/输入法会产生 Left 变体） */
function isArrowKey(input: BrowserShortcutInput, direction: 'left' | 'right'): boolean {
  const suffix = direction === 'left' ? 'Left' : 'Right'
  return input.key === `Arrow${suffix}` || input.key === suffix || input.code === `Arrow${suffix}`
}

/**
 * 匹配浏览器快捷键。scope 语义见文件头注释。
 * 不匹配的输入一律返回 null，调用方据此放行（页面优先通道）或不拦截（保留键通道）。
 */
export function matchBrowserShortcut(
  input: BrowserShortcutInput,
  scope: BrowserShortcutScope
): BrowserCommand | null {
  const mod = input.control || input.meta
  const key = input.key
  const code = input.code || ''

  // ── 保留键：Ctrl+T / Ctrl+W / Ctrl+Shift+T / Ctrl+Tab / Ctrl+PgUp/PgDn /
  //    Ctrl+1…9 / F12 / Ctrl+Shift+I ──
  if (scope === 'reserved' || scope === 'host') {
    if (mod && !input.alt) {
      if (input.shift && isLetter(input, 't', 'KeyT')) return { type: 'reopen-closed-tab' }
      if (!input.shift && isLetter(input, 't', 'KeyT')) return { type: 'new-tab' }
      if (!input.shift && isLetter(input, 'w', 'KeyW')) return { type: 'close-tab' }
      if (key === 'Tab' || code === 'Tab') {
        return input.shift
          ? { type: 'prev-tab', via: 'tab' }
          : { type: 'next-tab', via: 'tab' }
      }
      if (key === 'PageDown' || code === 'PageDown') {
        return { type: 'next-tab', via: 'page' }
      }
      if (key === 'PageUp' || code === 'PageUp') {
        return { type: 'prev-tab', via: 'page' }
      }
      // Ctrl+1…8 切到第 n 个标签；Ctrl+9 切到最后一个（code 兜底 IME 下 key 变体）
      if (!input.shift) {
        const digitMatch = /^Digit([1-9])$/.exec(code)
        const digit = digitMatch ? digitMatch[1] : /^[1-9]$/.test(key) ? key : ''
        if (digit) {
          return digit === '9'
            ? { type: 'select-tab', index: 'last' }
            : { type: 'select-tab', index: Number(digit) - 1 }
        }
      }
    }
    if (!mod && !input.alt && !input.shift && key === 'F12') return { type: 'toggle-devtools' }
    if (mod && input.shift && !input.alt && isLetter(input, 'i', 'KeyI')) {
      return { type: 'toggle-devtools' }
    }
    if (scope === 'reserved') return null
  }

  // ── 页面优先键：Ctrl+L / Alt+D / F6 / F5 / Ctrl+R / 强刷变体 /
  //    Alt+←/→ / Ctrl+D ──
  if (scope === 'page-first' || scope === 'host') {
    if (mod && !input.alt && !input.shift && isLetter(input, 'l', 'KeyL')) {
      return { type: 'focus-address' }
    }
    if (!mod && input.alt && !input.shift && isLetter(input, 'd', 'KeyD')) {
      return { type: 'focus-address' }
    }
    if (!mod && !input.alt && !input.shift && key === 'F6') return { type: 'focus-address' }
    if (mod && !input.alt && !input.shift && isLetter(input, 'd', 'KeyD')) {
      return { type: 'bookmark' }
    }

    // 刷新族：F5 基础；Ctrl+R 基础；Ctrl/Shift 任一修饰升级强刷
    if (key === 'F5' && !input.alt) {
      return { type: 'reload', ignoreCache: mod || input.shift }
    }
    if (mod && !input.alt && isLetter(input, 'r', 'KeyR')) {
      return { type: 'reload', ignoreCache: input.shift }
    }

    // 后退/前进：Alt+←/→（鼠标侧键在 guest preload 直接映射，不经本函数）
    if (!mod && input.alt && !input.shift && isArrowKey(input, 'left')) return { type: 'back' }
    if (!mod && input.alt && !input.shift && isArrowKey(input, 'right')) return { type: 'forward' }
  }

  // ── host 专属：缩放族（Ctrl+=/-/0，shift 放行兼容 '+'）与页内查找（Ctrl+F） ──
  if (scope === 'host') {
    if (mod && !input.alt) {
      const isZoomInKey =
        key === '=' || key === '+' || code === 'Equal' || code === 'NumpadAdd'
      const isZoomOutKey = key === '-' || code === 'Minus' || code === 'NumpadSubtract'
      const isZoomResetKey = key === '0' || code === 'Digit0' || code === 'Numpad0'
      // Ctrl+Shift+= 在多数键盘上是 '+'，仍视为放大；其余 shift 组合不命中
      if (!input.shift || key === '+' || key === '=') {
        if (isZoomInKey) return { type: 'zoom', action: 'in' }
        if (isZoomOutKey) return { type: 'zoom', action: 'out' }
        if (isZoomResetKey) return { type: 'zoom', action: 'reset' }
      }
      if (!input.shift && isLetter(input, 'f', 'KeyF')) return { type: 'open-find' }
    }
  }

  return null
}
