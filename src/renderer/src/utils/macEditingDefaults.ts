/**
 * macOS 原生输入编辑兜底。
 *
 * mac 自定义应用菜单把编辑快捷键（Cmd+C/V/X/A/Z/Shift+Z）重注入为 keydown，
 * 让编辑器自定义链路优先处理。但 Chromium 在 macOS 上对原生 input/textarea
 * 没有 keydown 默认编辑行为（Windows/Linux 才有），因此未被任何处理器消费的
 * 按键在这里补齐原生语义——与 Chrome/VS Code 等 mac 应用的浏览器层兜底同构。
 *
 * 终端（xterm-helper-textarea）自身实现了 Cmd+C/V，明确排除，避免双重粘贴。
 */

function isEditableTarget(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false
  if (target.closest('.xterm-helper-textarea')) return false
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return true
  return target.isContentEditable
}

function installMacEditingDefaults(): void {
  if (typeof window === 'undefined' || window.api?.platform !== 'darwin') return

  window.addEventListener('keydown', (event) => {
    if (!event.metaKey || event.ctrlKey || event.altKey) return
    if (event.defaultPrevented) return
    if (!isEditableTarget(event.target)) return

    const key = event.key.toLowerCase()
    if (event.shiftKey && !(key === 'z')) return

    if (key === 'c' && !event.shiftKey) {
      document.execCommand('copy')
    } else if (key === 'x' && !event.shiftKey) {
      document.execCommand('cut')
    } else if (key === 'a' && !event.shiftKey) {
      document.execCommand('selectAll')
    } else if (key === 'z' && !event.shiftKey) {
      document.execCommand('undo')
    } else if (key === 'z' && event.shiftKey) {
      document.execCommand('redo')
    } else if (key === 'v' && !event.shiftKey) {
      // execCommand('paste') 在渲染层被禁用；读剪贴板后按文本插入，
      // insertText 走原生输入管线，撤销栈行为与正常键入一致。
      void navigator.clipboard
        .readText()
        .then((text) => {
          if (text) document.execCommand('insertText', false, text)
        })
        .catch(() => undefined)
    } else {
      return
    }
    event.preventDefault()
  })
}

installMacEditingDefaults()
