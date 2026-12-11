import { app, BrowserWindow, Menu, webContents } from 'electron'

/**
 * macOS 应用菜单。
 *
 * 不设菜单时 Electron 使用默认模板，其中 close/reload/undo/copy 等 role 的
 * accelerator 会在按键到达渲染层之前被系统菜单拦截：
 * - Cmd+W 直接关闭整个应用窗口（吞掉渲染层的关闭标签）；
 * - Cmd+Z/Cmd+Shift+Z 走 webContents.undo()，绕过 ProseMirror/快照撤销栈；
 * - Cmd+C/V/X/A 触发原生 edit roles，绕过 xlsx TSV 复制等 keydown 自定义逻辑；
 * - Cmd+R 整页静默 reload。
 *
 * 这里的自定义菜单保留标准 macOS 菜单结构，但编辑类条目不走 role，而是把按键
 * 重注入到输入焦点所在的 webContents，由渲染层按既有 keydown 链路分发（宿主
 * 渲染层另有兜底：未消费时落到原生 input/textarea 的编辑行为，见
 * macEditingDefaults.ts）。
 *
 * webview 内聚焦时宿主 window 级 keydown 监听收不到按键，而 webview 内也没有
 * 渲染层快捷键链路，因此对 webview 焦点直接调用原生编辑命令；这是 Chromium
 * 在网页内的标准行为，与浏览器一致。
 */

/** 输入焦点最近一次落到的 webContents（含 webview 内焦点），devtools 除外。 */
let lastFocusedWebContents: Electron.WebContents | null = null

function isDevtoolsWebContents(contents: Electron.WebContents): boolean {
  return contents.getURL().startsWith('devtools://')
}

function trackFocusedWebContents(): void {
  const attach = (contents: Electron.WebContents): void => {
    if (isDevtoolsWebContents(contents)) return
    contents.on('focus', () => {
      lastFocusedWebContents = contents
    })
    contents.once('destroyed', () => {
      if (lastFocusedWebContents === contents) lastFocusedWebContents = null
    })
  }
  webContents.getAllWebContents().forEach(attach)
  app.on('web-contents-created', (_event, contents) => {
    attach(contents)
  })
}

function resolveFocusedWebContents(): Electron.WebContents | null {
  // webview guest 的 'focus' 事件在 Electron 里不会可靠派发，手动跟踪会落空；
  // getFocusedWebContents() 是覆盖 guest/devtools 的官方焦点查询，实测正确。
  const focused = webContents.getFocusedWebContents()
  if (focused && !focused.isDestroyed() && !isDevtoolsWebContents(focused)) {
    return focused
  }
  if (lastFocusedWebContents && !lastFocusedWebContents.isDestroyed()) {
    return lastFocusedWebContents
  }
  const win = BrowserWindow.getFocusedWindow()
  return win && !win.isDestroyed() ? win.webContents : null
}

interface ForwardedKeyStroke {
  key: string
  shift?: boolean
  alt?: boolean
}

/**
 * 把快捷键作为真实按键重注入焦点 webContents。宿主窗口 focus 时（含其内部任意
 * DOM 焦点）渲染层 keydown 链路原样接管；Cmd+W 始终注入宿主窗口顶层 webContents，
 * 使关闭标签/面板的路由不受 webview 焦点位置影响。
 */
function forwardKeyStroke(stroke: ForwardedKeyStroke, toHostWindowTop = false): void {
  const win = BrowserWindow.getFocusedWindow()
  let target: Electron.WebContents | null
  if (toHostWindowTop) {
    target = win && !win.isDestroyed() ? win.webContents : null
  } else {
    target = resolveFocusedWebContents()
  }
  if (!target || target.isDestroyed()) return
  if (!win || win.isDestroyed()) return
  const input: Electron.KeyboardInputEvent = {
    type: 'keyDown',
    keyCode: stroke.key,
    modifiers: ['meta', ...(stroke.shift ? (['shift'] as const) : []), ...(stroke.alt ? (['alt'] as const) : [])]
  }
  target.sendInputEvent(input)
}

const EDIT_KEY_BY_COMMAND: Record<string, ForwardedKeyStroke> = {
  undo: { key: 'z' },
  redo: { key: 'z', shift: true },
  cut: { key: 'x' },
  copy: { key: 'c' },
  paste: { key: 'v' },
  selectAll: { key: 'a' }
}

type EditCommand = keyof typeof EDIT_KEY_BY_COMMAND

/** webview 内聚焦时无渲染层快捷键链路，直接调用原生编辑命令（Chromium 网页内标准行为）。 */
function runEditCommand(command: EditCommand): void {
  const target = resolveFocusedWebContents()
  if (!target || target.isDestroyed()) return
  if (target.getType() === 'webview') {
    switch (command) {
      case 'undo': target.undo(); return
      case 'redo': target.redo(); return
      case 'cut': target.cut(); return
      case 'copy': target.copy(); return
      case 'paste': target.paste(); return
      case 'selectAll': target.selectAll(); return
    }
  }
  forwardKeyStroke(EDIT_KEY_BY_COMMAND[command])
}

function editMenuItem(label: string, command: EditCommand, accelerator: string): Electron.MenuItemConstructorOptions {
  return {
    label,
    accelerator,
    click: () => runEditCommand(command)
  }
}

export function installMacAppMenu(): void {
  if (process.platform !== 'darwin') return

  trackFocusedWebContents()

  const appName = app.getName()

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: appName,
      submenu: [
        // role 的默认文案跟随系统语言且依赖 app 本地化包；应用未做多语言打包，
        // 显式给中文 label 避免英文菜单与全中文界面混排
        { role: 'about', label: `关于 ${appName}` },
        { type: 'separator' },
        { role: 'services', label: '服务' },
        { type: 'separator' },
        { role: 'hide', label: `隐藏 ${appName}` },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: `退出 ${appName}` }
      ]
    },
    {
      label: '编辑',
      submenu: [
        editMenuItem('撤销', 'undo', 'CmdOrCtrl+Z'),
        editMenuItem('重做', 'redo', 'Shift+CmdOrCtrl+Z'),
        { type: 'separator' },
        editMenuItem('剪切', 'cut', 'CmdOrCtrl+X'),
        editMenuItem('复制', 'copy', 'CmdOrCtrl+C'),
        editMenuItem('粘贴', 'paste', 'CmdOrCtrl+V'),
        editMenuItem('全选', 'selectAll', 'CmdOrCtrl+A')
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'togglefullscreen', label: '进入全屏' },
        { type: 'separator' },
        { role: 'toggleDevTools', label: '开发者工具' }
      ]
    },
    {
      label: '窗口',
      submenu: [
        {
          label: '关闭标签页',
          accelerator: 'CmdOrCtrl+W',
          click: () => forwardKeyStroke({ key: 'w' }, true)
        },
        {
          // 鼠标点击语义必须是"关闭窗口"本身；accelerator 覆盖掉 role 默认的
          // Cmd+W（否则会与关闭标签页冲突），对齐浏览器的 Cmd+Shift+W 惯例。
          role: 'close',
          label: '关闭窗口',
          accelerator: 'Shift+CmdOrCtrl+W'
        },
        { type: 'separator' },
        { role: 'minimize', label: '最小化' },
        { type: 'separator' },
        { role: 'front', label: '全部置于前台' }
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
