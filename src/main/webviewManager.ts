/**
 * Webview 和窗口管理模块
 * 负责主窗口创建、Webview 注入脚本、上下文菜单以及新窗口管理
 */

import { app, screen, session, BrowserWindow, shell, nativeImage, Tray, Menu, dialog, webContents, ipcMain } from 'electron'
import { writeClipboardText } from './utils/clipboardCompat'
import { randomUUID } from 'crypto'
import { join, basename } from 'path'
import { accessSync } from 'fs'
import { writeFile } from 'fs/promises'
import { is } from '@electron-toolkit/utils'
import type Store from 'electron-store'
import type { AppThemeService } from './services/AppThemeService'
import { startSummaryPromptsWatcher } from './summaryPrompts'
import { generateNoteCaptureScript } from '../shared/utils/webviewScripts'
import type { NoteDraft } from '../shared/types/notes'
import type { AnnotationCaptureRequest } from '../shared/types/annotations'
import type { ContextMenuEntry } from '../shared/types/contextMenu'
import { WORKBENCH_FILE_SCHEME } from './services/workbenchService'
import { authStateService } from './services/AuthStateService'
import { hasGoogleLoginCookie, initGoogleAuthCookieTracker, isGoogleCookieDomain, reloadMatchingWebviews, unwrapSigninRedirectUrl } from './services/sessionCookieService'
import { detectSystemBrowser, externalBrowserAuthService } from './services/externalBrowserAuthService'
import { getBrowserUseService } from './services/browserUse'
import { platformAuthStorage } from '../shared/config/selectors'
import { matchBrowserShortcut } from '../shared/utils/browserShortcuts'
import type { NoteManager } from './noteManager'
import { hasActiveNativeDownloadContext } from './services/ImageDownloadService'

let noteManagerInstance: NoteManager | null = null
export function setNoteManager(manager: NoteManager): void {
    noteManagerInstance = manager
}

export function getNoteManager(): NoteManager | null {
    return noteManagerInstance
}

// 已注册 handler 的 webContents 集合，用于幂等守卫
// （re-attach / guest 重 parent / OAuth 重定向循环时避免监听线性累积）
const registeredWebContentsSet = new WeakSet<Electron.WebContents>()

// ── HTML5 全屏窗口联动（P1-3）──
// 网页请求全屏时 Chromium 只在 guest 视口内铺满，渲染层 CSS 负责覆盖面板布局，
// 这里负责让宿主窗口进入系统全屏（目标行为：视频铺满整个屏幕）。
// 同一窗口多个 webview 可能先后全屏（多面板并存），按引用计数进出；
// guest 销毁时视为一次退出。用户手动 Esc 退出系统全屏属主动降级，不回推网页状态。
const htmlFullscreenCounts = new Map<number, number>()

function setupHtmlFullscreenLinkage(webContents: Electron.WebContents): void {
    const adjust = (delta: 1 | -1): void => {
        const owner = BrowserWindow.fromWebContents(webContents.hostWebContents ?? webContents)
        if (!owner || owner.isDestroyed()) return
        const windowId = owner.id
        const next = Math.max(0, (htmlFullscreenCounts.get(windowId) ?? 0) + delta)
        if (next === 0) {
            htmlFullscreenCounts.delete(windowId)
        } else {
            htmlFullscreenCounts.set(windowId, next)
        }
        const shouldBeFullScreen = next > 0
        if (owner.isFullScreen() !== shouldBeFullScreen) {
            owner.setFullScreen(shouldBeFullScreen)
        }
    }
    let active = false
    webContents.on('enter-html-full-screen', () => {
        if (getWebviewKind(webContents.id) !== 'browser') return
        if (active) return
        active = true
        adjust(1)
    })
    const release = (): void => {
        if (!active) return
        active = false
        adjust(-1)
    }
    webContents.on('leave-html-full-screen', release)
    webContents.once('destroyed', release)
}

// 主窗口统一最小宽度基线：工作台在窄窗（< ~1286px）下通过自动收起左栏适配，
// 不再随副栏展开强行撑宽主窗口到 1406px。
const MAIN_MIN_WIDTH_SINGLE = 1100
let mainWindow: BrowserWindow | null = null
let quickWindow: BrowserWindow | null = null
let quickWindowReady = false
let quickWindowShowRequested = false
let quickWindowFocusRequested = true
let quickWindowShowTimer: ReturnType<typeof setTimeout> | null = null
export function getQuickWindow(): BrowserWindow | null { return quickWindow }
export function requestQuickWindowShow(focus = true): boolean {
    if (!quickWindow || quickWindow.isDestroyed()) return false
    quickWindowShowRequested = true
    quickWindowFocusRequested = focus
    if (quickWindowReady) {
        quickWindowShowRequested = false
        if (focus) showAndFocusWindow(quickWindow)
        else quickWindow.show()
    }
    if (quickWindowShowTimer) clearTimeout(quickWindowShowTimer)
    const requestedWindow = quickWindow
    quickWindowShowTimer = setTimeout(() => {
        quickWindowShowTimer = null
        if (quickWindow !== requestedWindow || requestedWindow.isDestroyed() || !quickWindowShowRequested) return
        quickWindowShowRequested = false
        if (quickWindowFocusRequested) showAndFocusWindow(requestedWindow)
        else requestedWindow.show()
    }, 1200)
    return true
}
// 只将从快捷窗口打开的后台任务网页视为同一次窗口交互。
const backgroundPreviewOwners = new Map<BrowserWindow, BrowserWindow | null>()
let scheduleQuickBlurHide: (() => void) | null = null

export function showBackgroundPreview(win: BrowserWindow, owner: BrowserWindow | null, destroyOnClose: () => boolean = () => false): void {
    if (!backgroundPreviewOwners.has(win)) {
        win.on('close', (event) => {
            if (isQuitting) return
            event.preventDefault()
            const source = backgroundPreviewOwners.get(win)
            const returnToQuick = source === quickWindow && source && !source.isDestroyed() && source.isVisible() && win.isFocused()
            if (destroyOnClose()) win.destroy()
            else win.hide()
            if (returnToQuick) showAndFocusWindow(source)
        })
        // 快捷窗口自身已失焦，网页再失焦时仍需检查是否切到了外部应用。
        win.on('blur', () => {
            if (backgroundPreviewOwners.get(win) === quickWindow) scheduleQuickBlurHide?.()
        })
        win.on('closed', () => {
            const fromQuick = backgroundPreviewOwners.get(win) === quickWindow
            backgroundPreviewOwners.delete(win)
            if (fromQuick) scheduleQuickBlurHide?.()
        })
    }
    backgroundPreviewOwners.set(win, owner)
    showAndFocusWindow(win)
}

const quickPrimaryWebviews = new Set<number>()
let quickSidebarExpanded = false

export function registerQuickPrimaryWebview(id: number): boolean {
    const guest = webContents.fromId(id)
    if (!quickWindow || !guest || guest.hostWebContents !== quickWindow.webContents) return false
    if (quickPrimaryWebviews.has(id)) return true
    quickPrimaryWebviews.add(id)
    guest.once('destroyed', () => quickPrimaryWebviews.delete(id))
    return true
}

export function setQuickSidebarExpanded(expanded: boolean, panelWidth: number): number {
    const win = quickWindow
    if (!win || win.isDestroyed()) return 0
    if (expanded === quickSidebarExpanded) return win.getBounds().width
    const bounds = win.getBounds()
    if (expanded) {
        const area = screen.getDisplayMatching(bounds).workArea
        const width = Math.min(bounds.width + panelWidth, area.width)
        const x = Math.min(bounds.x, area.x + area.width - width)
        win.setBounds({ ...bounds, x: Math.max(area.x, x), width })
    } else {
        // 从当前宽度只减去侧栏实际占用宽度，保留用户展开期间调整过的主区域宽度。
        win.setBounds({ ...bounds, width: Math.max(320, bounds.width - panelWidth) })
    }
    quickSidebarExpanded = expanded
    return win.getBounds().width
}
let diagnosticsWindow: BrowserWindow | null = null
let appearanceThemeService: AppThemeService | null = null
export function setAppearanceThemeService(service: AppThemeService): void { appearanceThemeService = service }
const themedWindowBackground = (kind: 'main' | 'aux'): string =>
    appearanceThemeService?.getWindowBackground(kind) ?? (kind === 'main' ? '#EBF4FF' : '#FFFFFF')
export function getDiagnosticsWindow(): BrowserWindow | null { return diagnosticsWindow }

export function showAndFocusWindow(win: BrowserWindow | null): void {
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) {
        win.restore()
    }
    win.show()
    win.moveTop()
    const wasAlwaysOnTop = win.isAlwaysOnTop()
    if (!wasAlwaysOnTop) {
        win.setAlwaysOnTop(true)
    }
    win.focus()
    if (!wasAlwaysOnTop) {
        setTimeout(() => {
            if (!win || win.isDestroyed()) return
            win.setAlwaysOnTop(false)
        }, 50)
    }
}

const browserWindows = new Set<BrowserWindow>()

let tray: Tray | null = null
export function getTray(): Tray | null { return tray }
let selectionToolbarMenuItem: Electron.MenuItem | null = null

export function syncSelectionToolbarMenuState(enabled: boolean): void {
    if (selectionToolbarMenuItem) selectionToolbarMenuItem.checked = enabled
}

let isQuitting = false
export function setQuitting(v: boolean): void { isQuitting = v }
export function getIsQuitting(): boolean { return isQuitting }

export function getMainWindow(): BrowserWindow | null {
    if (!mainWindow || mainWindow.isDestroyed()) return null
    return mainWindow
}

function getIconPngPath(): string {
    return join(app.getAppPath(), 'assets', 'logo.png')
}

function createWin32IconFromPng(pngPath: string): Electron.NativeImage {
    const src = nativeImage.createFromPath(pngPath)
    if (src.isEmpty()) return src

    const { width: srcW, height: srcH } = src.getSize()
    const scanMaxSide = 512
    const scanScale = Math.min(1, scanMaxSide / Math.max(srcW, srcH))
    const scanW = Math.max(1, Math.round(srcW * scanScale))
    const scanH = Math.max(1, Math.round(srcH * scanScale))
    const scanImg = scanScale < 1 ? src.resize({ width: scanW, height: scanH, quality: 'best' }) : src
    const { width: w, height: h } = scanImg.getSize()
    const bitmap = scanImg.toBitmap()

    let minX = w
    let minY = h
    let maxX = -1
    let maxY = -1
    const alphaThreshold = 8

    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const alpha = bitmap[(y * w + x) * 4 + 3]
            if (alpha > alphaThreshold) {
                if (x < minX) minX = x
                if (y < minY) minY = y
                if (x > maxX) maxX = x
                if (y > maxY) maxY = y
            }
        }
    }

    let content = scanImg
    if (maxX >= minX && maxY >= minY) {
        const cropW = maxX - minX + 1
        const cropH = maxY - minY + 1
        const cropped = Buffer.alloc(cropW * cropH * 4)
        for (let y = 0; y < cropH; y++) {
            const srcStart = ((minY + y) * w + minX) * 4
            const srcEnd = srcStart + cropW * 4
            const dstStart = y * cropW * 4
            bitmap.copy(cropped, dstStart, srcStart, srcEnd)
        }
        content = nativeImage.createFromBitmap(cropped, { width: cropW, height: cropH })
    }

    const outSide = 256
    const paddingPx = 2
    const innerSide = Math.max(1, outSide - paddingPx * 2)
    const { width: cW, height: cH } = content.getSize()
    const fitScale = innerSide / Math.max(cW, cH)
    const drawW = Math.max(1, Math.round(cW * fitScale))
    const drawH = Math.max(1, Math.round(cH * fitScale))
    const drawImg = content.resize({ width: drawW, height: drawH, quality: 'best' })
    const drawBitmap = drawImg.toBitmap()

    const out = Buffer.alloc(outSide * outSide * 4, 0)
    const offsetX = Math.floor((outSide - drawW) / 2)
    const offsetY = Math.floor((outSide - drawH) / 2)

    for (let y = 0; y < drawH; y++) {
        const srcStart = y * drawW * 4
        const srcEnd = srcStart + drawW * 4
        const dstStart = ((offsetY + y) * outSide + offsetX) * 4
        drawBitmap.copy(out, dstStart, srcStart, srcEnd)
    }

    return nativeImage.createFromBitmap(out, { width: outSide, height: outSide })
}

function getWindowIcon(): string | Electron.NativeImage {
    const pngPath = getIconPngPath()
    if (process.platform === 'win32') {
        return createWin32IconFromPng(pngPath)
    }
    return pngPath
}

function getTrayIconPath(): string {
    const file = process.platform === 'darwin' ? 'tray-iconTemplate.png' : 'tray-icon.png'
    const candidate = join(app.getAppPath(), 'assets', file)
    try { accessSync(candidate); return candidate } catch { return getIconPngPath() }
}

export function createTray(
    getSelectionToolbarEnabled: () => boolean,
    setSelectionToolbarEnabled: (enabled: boolean) => { success: boolean; error?: string }
): void {
    if (tray) return
    const iconPath = getTrayIconPath()
    let image = nativeImage.createFromPath(iconPath)
    // macOS 菜单栏图标：使用彩色应用图标并缩放到状态栏高度，不标记为 template（否则渲染成黑色剪影）
    if (process.platform === 'darwin' && !image.isEmpty()) {
        image = image.resize({ height: 22 })
        // dev 模式下 Dock 默认显示 Electron 图标，显式替换为应用图标（打包后由 icns 生效）。
        // 用带 ~10% 透明边距的 dock-icon.png：logo.png 图稿铺满画布，直接用作 Dock 图标会显得比其他应用大
        const dockIconPath = join(app.getAppPath(), 'assets', 'dock-icon.png')
        try { accessSync(dockIconPath); app.dock?.setIcon(nativeImage.createFromPath(dockIconPath)) }
        catch { app.dock?.setIcon(nativeImage.createFromPath(iconPath)) }
    }
    tray = new Tray(image)
    tray.setToolTip('MultiDeck')

    const contextMenu = Menu.buildFromTemplate([
        { label: '显示主界面', click: () => { showAndFocusWindow(mainWindow); getQuickWindow()?.hide() } },
        { label: '召唤快捷弹窗', click: () => {
            const qw = getQuickWindow()
            if (!qw) return
            showAndFocusWindow(qw)
        } },
        {
            id: 'selection-toolbar-toggle',
            label: '快捷工具条',
            type: 'checkbox',
            checked: getSelectionToolbarEnabled(),
            click: (menuItem) => {
                const result = setSelectionToolbarEnabled(!getSelectionToolbarEnabled())
                menuItem.checked = getSelectionToolbarEnabled()
                if (!result.success && result.error) {
                    console.warn(`[Tray] Failed to update selection toolbar: ${result.error}`)
                }
            }
        },
        { type: 'separator' },
        { label: '退出', click: () => { app.quit() } }
    ])
    selectionToolbarMenuItem = contextMenu.getMenuItemById('selection-toolbar-toggle') ?? null
    tray.setContextMenu(contextMenu)

    tray.on('click', () => {
        if (!mainWindow) return
        if (mainWindow.isVisible()) mainWindow.hide()
        else { showAndFocusWindow(mainWindow); getQuickWindow()?.hide() }
    })
}

export function destroyTray(): void {
    tray?.destroy()
    tray = null
    selectionToolbarMenuItem = null
}

function parseHttpUrl(value: string): URL | null {
    try {
        const url = new URL(value)
        return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
    } catch {
        return null
    }
}

function isGoogleAuthUrl(value: string, includeSignin = false): boolean {
    const url = parseHttpUrl(value)
    if (!url) return false
    if (url.hostname === 'accounts.google.com') return true
    if (!url.hostname.endsWith('.google.com')) return false
    return url.pathname.startsWith('/accounts') || (includeSignin && url.pathname.startsWith('/signin'))
}

function isGoogleAuthPage(value: string): boolean {
    const url = parseHttpUrl(value)
    if (!url) return false
    const host = url.hostname.toLowerCase()
    if (host === 'accounts.google.com' || host === 'accounts.youtube.com' || host === 'myaccount.google.com') {
        return true
    }
    if (!host.endsWith('.google.com')) return false
    return (
        url.pathname.startsWith('/accounts') ||
        url.pathname.startsWith('/signin') ||
        url.pathname.startsWith('/ServiceLogin') ||
        url.pathname.startsWith('/v3/signin')
    )
}

function isGoogleHardRejectedUrl(value: string): boolean {
    const url = parseHttpUrl(value)
    if (!url || url.hostname.toLowerCase() !== 'accounts.google.com') return false
    const lowerPath = url.pathname.toLowerCase()
    return lowerPath.includes('/rejected') || lowerPath.includes('/deniedsigninrejected')
}

function isGooglePassiveOrAuthUserSwitchUrl(value: string): boolean {
    const url = parseHttpUrl(value)
    if (!url || url.hostname.toLowerCase() !== 'accounts.google.com') return false
    if (url.searchParams.get('passive') === 'true') return true
    if (url.searchParams.has('authuser')) {
        const continueParam = url.searchParams.get('continue')
        if (continueParam) {
            const cont = parseHttpUrl(unwrapSigninRedirectUrl(continueParam))
            if (cont && cont.hostname.toLowerCase() === 'gemini.google.com') {
                return true
            }
        }
    }
    return false
}

function resolveFallbackReturnUrl(wc: Electron.WebContents): string | undefined {
    const currentRaw = unwrapSigninRedirectUrl(wc.getURL())
    const current = parseHttpUrl(currentRaw)
    if (current && current.protocol === 'https:' && current.hostname.toLowerCase() !== 'accounts.google.com') {
        return current.href
    }
    try {
        const entries = wc.navigationHistory.getAllEntries()
        for (let i = entries.length - 1; i >= 0; i -= 1) {
            const unwrapped = unwrapSigninRedirectUrl(entries[i]?.url ?? '')
            const entry = parseHttpUrl(unwrapped)
            if (entry && entry.protocol === 'https:' && entry.hostname.toLowerCase() !== 'accounts.google.com') {
                return entry.href
            }
        }
    } catch {
        // ignore navigationHistory error
    }
    return undefined
}

function isGeminiUrl(value: string): boolean {
    return parseHttpUrl(value)?.hostname === 'gemini.google.com'
}

function logUrlHost(value: string): string {
    return parseHttpUrl(value)?.hostname ?? '[non-http-url]'
}

export function openBrowserWindowInternal(url: string): void {
    const safeUrl = parseHttpUrl(url)
    if (!safeUrl) return
    console.log('[Main] openBrowserWindowInternal -> shell.openExternal:', safeUrl.hostname)
    void shell.openExternal(safeUrl.href).catch(() => {
        console.error('[Main] openExternal failed for:', safeUrl.hostname)
    })
}

/**
 * Webview 类型注册表：AI 平台面板（默认，未注册即视为 ai）与浏览器型面板（browser）的
 * 外链行为完全不同——AI 面板外链必须去系统浏览器（站点登录态/跳出语义），
 * 浏览器型面板是用户主动浏览的容器，外链必须留在面板内部导航。
 * 渲染层在拿到 webContentsId 后经 `webview:register-type` 登记；webContents 销毁时自动清理。
 */
export type WebviewKind = 'ai' | 'browser'

const webviewKindRegistry = new Map<number, WebviewKind>()

export function registerWebviewKind(webContentsId: number, kind: WebviewKind): void {
    webviewKindRegistry.set(webContentsId, kind)
    if (kind === 'browser') {
        // 竞态兜底：首次注入可能发生在类型登记之前（ai 模式已安装链接拦截），
        // 执行关闭标记+kind 标记，统一注入脚本的运行时分支据此切到 browser 语义，
        // 无需重新注入（P0-4 竞态修复；__mmCiDisabled 兼容旧文档的 ai 拦截）。
        try {
            const wc = webContents.fromId(webContentsId)
            if (wc && !wc.isDestroyed() && wc.mainFrame) {
                void wc.mainFrame
                    .executeJavaScript("window.__mmCiDisabled = true; window.__mmWebviewKind = 'browser'", true)
                    .catch(() => undefined)
            }
        } catch {
            // webContents 竞态销毁时静默降级
        }
    }
}

export function unregisterWebviewKind(webContentsId: number): void {
    webviewKindRegistry.delete(webContentsId)
}

export function getWebviewKind(webContentsId: number): WebviewKind {
    return webviewKindRegistry.get(webContentsId) ?? 'ai'
}

/**
 * 主窗口应用内浏览器目标名册：渲染层当前激活模式下可用的内置浏览器目标快照
 * （自由工作台下的 web 面板 id，或文档工作台下可用的侧边浏览器槽位哨兵）。
 * 用于决定 AI 面板外链去向——存在可用目标时转发渲染层在面板/槽位内新开标签，
 * 否则回退系统浏览器。名册只作路由判据，实际开 tab 由渲染层处理（含最终的
 * store 态校验与系统浏览器兜底），主进程不解析面板或槽位内部结构。
 */
let freeBrowserPaneIds: string[] = []

export function syncFreeBrowserPanes(paneIds: string[]): void {
    freeBrowserPaneIds = Array.isArray(paneIds) ? [...paneIds] : []
}

export function hasFreeBrowserPanes(): boolean {
    return freeBrowserPaneIds.length > 0
}

/**
 * AI 面板外链统一出口：仅当来源 webview 属于当前可见且未最小化的主窗口，
 * 且当前激活模式存在可用应用内浏览器目标（自由工作台浏览器面板或文档工作台浏览器槽位）时，
 * 交给主窗口渲染层在面板/槽位内新开标签；其他窗口（如快捷弹窗）或主窗口不可见时一律回退系统浏览器。
 */
export function routeExternalLinkToFreeBrowser(url: string, sourceWebContents?: Electron.WebContents): boolean {
    if (!hasFreeBrowserPanes()) return false
    const target = mainWindow
    if (!target || target.isDestroyed() || !target.isVisible() || target.isMinimized()) return false
    if (sourceWebContents && sourceWebContents.hostWebContents !== target.webContents) return false
    console.log('[Main] open link routed to free browser pane:', logUrlHost(url))
    target.webContents.send('webview:open-browser-pane', { url })
    return true
}

/**
 * 点击拦截/缩放捕获注入脚本。mode='ai'（默认）安装完整链接拦截；
 * mode='browser' 只保留 Ctrl+滚轮缩放捕获——浏览器面板依赖 Chromium 原生导航，
 * 链接点击不应被吞掉页面自身处理（P0-4 根因修复）。
 * 竞态兜底：类型登记晚于首次注入时，主进程补执行一行脚本置 __mmCiDisabled，
 * 已安装的点击监听读到标记直接放行。
 */
export function getWebviewClickInterceptorScript(mode: 'ai' | 'browser' = 'ai'): string {
    return `
    (function() {
      try {
        // 统一脚本（P0-4 竞态修复）：两种类型注入同一份代码，行为差异由运行时
        // window.__mmWebviewKind 决定——类型登记 IPC 晚于首次注入时，登记侧只写标记，
        // 无需重新注入，避免 ai 模式注入后 browser 模式的修饰键处理器永久缺失。
        if (typeof window.__mmWebviewKind !== 'string') {
          window.__mmWebviewKind = ${JSON.stringify(mode)};
        }
        function mmKind() {
          return window.__mmWebviewKind === 'browser' ? 'browser' : 'ai';
        }
        const guardKey = Symbol.for('__mm_ci');
        if (window[guardKey]) return 'skip';
        window[guardKey] = true;

        function mmLog(msg) {
          try { console.log('__MM_LOG__:' + msg); } catch {}
        }

        function openUrl(url, blank) {
          // blank=1 表示用户点了 target=_blank 链接（或由弹出窗口链路转发），
          // 浏览器型面板据此决定"当前标签导航 vs 新开面板内标签"。
          try { console.log('__OPEN_LINK__:' + (blank ? '1|' : '0|') + url); } catch {}
        }

        function getExternalHttpUrl(url) {
          try {
            const parsed = new URL(url, location.href);
            if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin !== location.origin) {
              return parsed.href;
            }
          } catch {}
          return null;
        }

        function isGoogleAuthUrl(url, includeSignin) {
          try {
            const parsed = new URL(url, location.href);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
            if (parsed.hostname === 'accounts.google.com') return true;
            return parsed.hostname.endsWith('.google.com') &&
              (parsed.pathname.startsWith('/accounts') || (includeSignin && parsed.pathname.startsWith('/signin')));
          } catch {}
          return false;
        }

        function findAnchor(e) {
          if (e && typeof e.composedPath === 'function') {
            try {
              const path = e.composedPath();
              for (let i = 0; i < path.length; i++) {
                const node = path[i];
                if (node && node.tagName && String(node.tagName).toLowerCase() === 'a') {
                  return node;
                }
              }
            } catch {}
          }
          const t = e && e.target;
          if (!t) return null;
          if (typeof t.closest === 'function') return t.closest('a');
          if (t.parentElement && typeof t.parentElement.closest === 'function') return t.parentElement.closest('a');
          return null;
        }

        function getAnchorHref(link) {
          if (!link) return '';
          if (typeof link.href === 'string') return link.href;
          if (link.href && typeof link.href.baseVal === 'string') return link.href.baseVal;
          return (typeof link.getAttribute === 'function' && link.getAttribute('href')) || '';
        }

        // 弹窗拦截由主进程 webContents.setWindowOpenHandler 原生处理，不在页面内覆写 window.open，
        // 避免 window.open.toString() 失去 [native code] 特征。
        function onUserGesture(e) {
          // 浏览器型面板后置关闭标记：类型登记晚于注入的竞态兜底，命中后点击完全放行
          if (window.__mmCiDisabled || mmKind() === 'browser') return;
          const link = findAnchor(e);
          const href = getAnchorHref(link);
          if (link && href) {
            const isGoogleAuth = isGoogleAuthUrl(href, true);
            if (isGoogleAuth) {
              // 保留原生点击激活状态、referrer 与弹窗链路，不在页面内劫持 Google 登录链接
              return;
            }
            
            const externalUrl = getExternalHttpUrl(href);
            if (externalUrl) {
              e.preventDefault();
              e.stopPropagation();
              // Ctrl/Cmd+click 对齐 Chrome 新标签语义（面板内新开标签），
              // 与 target=_blank 走同一 newTab 路由
              const targetAttr = typeof link.target === 'string'
                ? link.target
                : (link.target && typeof link.target.baseVal === 'string' ? link.target.baseVal : '');
              openUrl(externalUrl, targetAttr === '_blank' || e.ctrlKey || e.metaKey);
            }
          }
        }
        // 跨域外链拦截仅 AI 面板生效：装装无害，运行时按 mmKind() 放行 browser 面板
        {
          window.addEventListener('click', onUserGesture, true);
        }

        // Ctrl+滚轮缩放捕获（对齐 Chrome）：页面缩放由宿主按 Chrome 阶梯实现，
        // guest 只负责探测与阻断——preventDefault 阻止站点级 ctrl+wheel 自定义行为
        // 与本面板的浏览器级缩放语义冲突；主进程再按 webview 类型决定是否转发。
        // 触控板捏合在 Chromium 里同样合成为 ctrl+wheel，因此这里一并覆盖。
        // 高频 pinch 事件按 60ms 空闲窗口合并为一次档位调整，避免连续跳档。
        let zoomAccum = 0;
        let zoomFlushTimer = null;
        function flushZoomWheel() {
          zoomFlushTimer = null;
          const steps = Math.round(zoomAccum / 100);
          zoomAccum = 0;
          if (steps !== 0) {
            try { console.log('__MM_ZOOM_WHEEL__:' + steps); } catch {}
          }
        }
        window.addEventListener('wheel', function(e) {
          if (!e.ctrlKey) return;
          e.preventDefault();
          zoomAccum += e.deltaY;
          if (Math.abs(zoomAccum) >= 100) {
            if (zoomFlushTimer) { clearTimeout(zoomFlushTimer); zoomFlushTimer = null; }
            flushZoomWheel();
          } else if (!zoomFlushTimer) {
            zoomFlushTimer = setTimeout(flushZoomWheel, 60);
          }
        }, { passive: false, capture: true });

        // 浏览器型面板的修饰键新标签语义（P0-4 预研项 1 的实测兜底）：
        // webview guest 没有浏览器外壳的「Ctrl/中键点击 → window-open」逻辑，
        // setWindowOpenHandler 收不到 disposition，必须由页面侧拦截补齐。
        // 规则（对齐 Chrome）：Ctrl/Cmd+点击与中键 → 后台新标签；Ctrl+Shift+点击 → 前台新标签。
        // 网页 preventDefault 过的点击完全放行（页面优先原则与页面优先键一致）；
        // 非 http(s) 协议（javascript:/mailto: 等）不拦，target=_blank 已走 window-open 通道不重复。
        {
          function resolveModifierTabOpen(e) {
            const link = findAnchor(e);
            const href = getAnchorHref(link);
            if (!link || !href) return null;
            // 修饰键新标签是浏览器型面板的语义；AI 面板保持原生行为
            // （跨域 Ctrl+点击由上面的 onUserGesture 拦去外链通道，同源本来就没有新标签语义）
            if (mmKind() !== 'browser') return null;
            try {
              const parsed = new URL(href, location.href);
              if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
              const targetAttr = typeof link.target === 'string'
                ? link.target
                : (link.target && typeof link.target.baseVal === 'string' ? link.target.baseVal : '');
              if (targetAttr === '_blank') return null;
              if (isGoogleAuthUrl(href, true)) return null;
              return parsed.href;
            } catch {
              return null;
            }
          }
          function signalTabOpen(url, background) {
            try { console.log('__OPEN_LINK_TAB__:' + (background ? 'bg|' : 'fg|') + url); } catch {}
          }
          // 中键按下瞬间 preventDefault 掉 autoscroll——链接上按下即表达了「开新标签」意图，
          // 与 Chrome 一致（autoscroll 只在非链接区域生效）。
          window.addEventListener('mousedown', function(e) {
            if (e.button !== 1) return;
            if (mmKind() !== 'browser') return;
            if (!findAnchor(e)) return;
            e.preventDefault();
          }, true);
          // 冒泡末段判定：页面先跑（捕获/目标阶段），defaultPrevented 即页面消费，浏览器不动作。
          window.addEventListener('click', function(e) {
            if (e.defaultPrevented || e.button !== 0) return;
            const ctrlLike = e.ctrlKey || e.metaKey;
            if (!ctrlLike) return;
            const url = resolveModifierTabOpen(e);
            if (!url) return;
            e.preventDefault();
            e.stopPropagation();
            signalTabOpen(url, !e.shiftKey);
          }, false);
          window.addEventListener('auxclick', function(e) {
            if (e.defaultPrevented || e.button !== 1) return;
            const url = resolveModifierTabOpen(e);
            if (!url) return;
            e.preventDefault();
            e.stopPropagation();
            signalTabOpen(url, true);
          }, false);
        }

        mmLog('click interceptor injected');
        return 'injected';
      } catch (err) {
        try { console.log('__MM_LOG__:inject failed: ' + String(err)); } catch {}
        return 'error';
      }
    })();
  `
}

const SHARED_PARTITION = 'persist:shared'

export function getGuestPreloadPath(): string {
    return join(__dirname, '../preload/guest.js')
}

function attachGuestPreloadGuard(hostWc: Electron.WebContents): void {
    hostWc.on('will-attach-webview', (_event, webPreferences) => {
        webPreferences.preload = getGuestPreloadPath()
        webPreferences.contextIsolation = true
        webPreferences.nodeIntegration = false
        webPreferences.sandbox = true
    })
}

interface StandardUserAgent {
    userAgent: string
    chromeMajor: string
    chromeFull: string
    platform: string
}

/**
 * 由内置 Chromium 版本重建标准 Chrome UA。
 * Electron 默认 UA 为 `<平台段> <应用名>/<版本> Chrome/<版本> Electron/<版本> Safari/537.36`，
 * 只删 `Electron/` 仍会留下应用名 token，因此整段重建；平台段原样保留以适配各平台。
 * Chrome 版本按 UA reduction 只保留主版本号，与真实 Chrome 一致。
 */
function buildStandardChromeUserAgent(): StandardUserAgent {
    const raw = session.fromPartition(SHARED_PARTITION).getUserAgent()
    const chromeMatch = raw.match(/Chrome\/([\d.]+)/)
    const chromeFull = chromeMatch?.[1] || process.versions.chrome || ''
    const chromeMajor = chromeFull.split('.')[0] ?? ''
    const platformAnchor = '(KHTML, like Gecko)'
    const anchorEnd = raw.indexOf(platformAnchor)
    const head = anchorEnd >= 0
        ? raw.slice(0, anchorEnd + platformAnchor.length)
        : 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko)'
    const platform = raw.includes('Windows NT')
        ? 'Windows'
        : raw.includes('Macintosh')
            ? 'macOS'
            : 'Linux'
    return {
        userAgent: chromeMajor ? `${head} Chrome/${chromeMajor}.0.0.0 Safari/537.36` : raw,
        chromeMajor,
        chromeFull: chromeFull || (chromeMajor ? `${chromeMajor}.0.0.0` : ''),
        platform
    }
}

let sharedSessionHardened = false

// ── 站点权限（P1-1）：persist:shared 同时承载 AI 平台面板与浏览器面板 ──
// - 非浏览器型来源显式放行（保持 AI 平台面板既有行为不变）；
// - 浏览器面板按方案策略表分流：media/geolocation/notifications/clipboard-read/openExternal 询问，
//   fullscreen/pointerLock/clipboard-sanitized-write 直接放行，hid/serial/usb/midiSysex 等直接拒绝；
// - 询问以「事件广播 → 渲染层气泡 → respond 回执」闭环，源+权限记忆用户决定。
import type { BrowserSitePermissionService } from './services/BrowserSitePermissionService'
import type { BrowserSitePermission } from '../shared/types/browserPermissions'

const ASK_PERMISSIONS = new Set<BrowserSitePermission>([
    'media',
    'geolocation',
    'notifications',
    'clipboard-read',
    'openExternal'
])
const ALLOW_PERMISSIONS = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write'])

let permissionHandlersInstalled = false

function originOfUrl(rawUrl: string): string {
    try {
        return new URL(rawUrl).origin
    } catch {
        return ''
    }
}

export function setupSharedSessionPermissions(permissionService: BrowserSitePermissionService): void {
    if (permissionHandlersInstalled) return
    permissionHandlersInstalled = true
    const sharedSession = session.fromPartition(SHARED_PARTITION)

    sharedSession.setPermissionRequestHandler((wc, permission, callback, details) => {
        const finish = (allowed: boolean): void => {
            try {
                callback(allowed)
            } catch {
                // webContents 竞态销毁时静默降级
            }
        }
        const isBrowser = wc && !wc.isDestroyed() && wc.getType() === 'webview' && getWebviewKind(wc.id) === 'browser'
        if (!isBrowser) {
            // AI 平台面板与主窗口自身：保持既有行为（默认全部允许）不变
            finish(true)
            return
        }
        const normalized = permission === 'clipboard-read' ? 'clipboard-read' : permission
        if (ALLOW_PERMISSIONS.has(normalized)) {
            finish(true)
            return
        }
        if (!ASK_PERMISSIONS.has(normalized as BrowserSitePermission)) {
            // hid/serial/usb/midiSysex 及其他未列权限：直接拒绝
            finish(false)
            return
        }
        const sitePermission = normalized as BrowserSitePermission
        const origin = originOfUrl(details?.requestingUrl || wc.getURL() || '')
        if (!origin || origin === 'null') {
            finish(false)
            return
        }
        const saved = permissionService.getDecision(origin, sitePermission)
        if (saved) {
            finish(saved === 'allow')
            return
        }
        const detail =
            sitePermission === 'openExternal' &&
            details &&
            'externalURL' in details &&
            typeof details.externalURL === 'string'
                ? details.externalURL
                : undefined
        const mediaTypes =
            details && 'mediaTypes' in details && Array.isArray(details.mediaTypes)
                ? (details.mediaTypes as Array<'video' | 'audio'>)
                : undefined
        const pendingEntry = permissionService.enqueue(
            { wcId: wc.id, origin, permission: sitePermission, mediaTypes, detail },
            (allowed) => finish(allowed)
        )
        if (!pendingEntry) return // 同源同权限已有未决请求，去重合并
        const owner = BrowserWindow.fromWebContents(wc.hostWebContents ?? wc) || mainWindow
        if (!owner || owner.isDestroyed()) {
            finish(false)
            return
        }
        owner.webContents.send('browser-permissions:request', {
            requestId: pendingEntry.requestId,
            wcId: wc.id,
            origin,
            permission: sitePermission,
            mediaTypes,
            detail
        })
    })

    // 检查处理器驱动 navigator.permissions.query / Notification.permission 状态：
    // 浏览器型来源有保存决定时按决定返回；未决返回 false——站点据此仍走请求通道
    // （getUserMedia 不受检查处理器影响，恒走请求处理器）。
    sharedSession.setPermissionCheckHandler((wc, permission, requestingOrigin) => {
        if (!wc || wc.isDestroyed() || wc.getType() !== 'webview') return true
        if (getWebviewKind(wc.id) !== 'browser') return true
        if (!ASK_PERMISSIONS.has(permission as BrowserSitePermission)) {
            if (ALLOW_PERMISSIONS.has(permission)) return true
            return false
        }
        const origin = typeof requestingOrigin === 'string' ? originOfUrl(requestingOrigin) : ''
        if (!origin) return false
        const saved = permissionService.getDecision(origin, permission as BrowserSitePermission)
        return saved === 'allow'
    })

    // 未决请求的生命周期收口：主框架跨源提交导航或 webview 销毁时按拒绝处理。
    // did-start-navigation 是发起阶段（早于卸载提示），同源 hash/站内导航不排除在外，
    // 由 targetOrigin 比对保证只有跨源才取消；destroyed 时全部取消。
    app.on('web-contents-created', (_event, contents) => {
        if (contents.getType() !== 'webview') return
        contents.on('did-start-navigation', (navDetails) => {
            if (!navDetails.isMainFrame || contents.isDestroyed()) return
            if (getWebviewKind(contents.id) !== 'browser') return
            const targetOrigin = originOfUrl(navDetails.url || '')
            if (!targetOrigin || targetOrigin === 'null') return
            permissionService.cancelForWebContents(contents.id, targetOrigin)
        })
        contents.once('destroyed', () => {
            permissionService.cancelForWebContents(contents.id)
        })
    })
}

function extractGreaseBrandFromSecChUa(headerValue: string): { brand: string; version: string } | null {
    const itemRegex = /"([^"]+)";\s*v="([^"]+)"/g
    let match: RegExpExecArray | null
    while ((match = itemRegex.exec(headerValue)) !== null) {
        const brand = match[1]
        const version = match[2]
        if (brand && version && brand !== 'Chromium' && brand !== 'Google Chrome') {
            return { brand, version }
        }
    }
    return null
}

function setHeaderCaseInsensitive(headers: Record<string, string | string[]>, name: string, value: string): void {
    const targetLower = name.toLowerCase()
    for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === targetLower) {
            delete headers[key]
        }
    }
    headers[name] = value
}

/**
 * 为共享 Session 伪装浏览器特征，使 webview 内的站点无法据 UA 或 Client Hints
 * 判定当前为非标准浏览器环境。幂等：多次调用只生效一次。
 */
export function setupSharedSessionUserAgent(): void {
    initGoogleAuthCookieTracker()
    const sharedSession = session.fromPartition(SHARED_PARTITION)
    const { userAgent, chromeMajor, chromeFull, platform } = buildStandardChromeUserAgent()
    sharedSession.setUserAgent(userAgent)
    if (chromeMajor) {
        // 同步全局回退 UA，防止未绑定 persist:shared 的请求回落到含 Electron/ 的默认 UA。
        app.userAgentFallback = userAgent
    }

    if (sharedSessionHardened || !chromeMajor) return
    sharedSessionHardened = true

    // 默认按 Electron 45（Chromium 156）原生 GREASE 初始化；若运行时从 Chromium 子资源头观察到
    // 新的 GREASE 品牌（未来 Electron 大版本升级轮换），动态同步更新，避免主文档与子资源冲突。
    let greaseBrand = { brand: 'Not:A-Brand', version: '8' }

    sharedSession.webRequest.onBeforeSendHeaders({ urls: ['https://*/*'] }, (details, callback) => {
        const requestHeaders = details.requestHeaders || {}
        const existingSecChUaKey = Object.keys(requestHeaders).find((k) => k.toLowerCase() === 'sec-ch-ua')
        if (existingSecChUaKey) {
            const rawVal = requestHeaders[existingSecChUaKey]
            const valStr = Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal || '')
            const parsedGrease = extractGreaseBrandFromSecChUa(valStr)
            if (parsedGrease) {
                greaseBrand = parsedGrease
            }
        }

        const chBrands = `"${greaseBrand.brand}";v="${greaseBrand.version}", "Chromium";v="${chromeMajor}", "Google Chrome";v="${chromeMajor}"`
        setHeaderCaseInsensitive(requestHeaders, 'sec-ch-ua', chBrands)
        setHeaderCaseInsensitive(requestHeaders, 'sec-ch-ua-mobile', '?0')
        setHeaderCaseInsensitive(requestHeaders, 'sec-ch-ua-platform', `"${platform}"`)

        const fullListKey = Object.keys(requestHeaders).find((k) => k.toLowerCase() === 'sec-ch-ua-full-version-list')
        if (fullListKey && chromeFull) {
            const chFullList = `"${greaseBrand.brand}";v="${greaseBrand.version}.0.0.0", "Chromium";v="${chromeFull}", "Google Chrome";v="${chromeFull}"`
            setHeaderCaseInsensitive(requestHeaders, 'sec-ch-ua-full-version-list', chFullList)
        }

        callback({ requestHeaders })
    })
}

let googleAuthWindow: BrowserWindow | null = null

function createGoogleAuthWindowOptions(): Electron.BrowserWindowConstructorOptions {
    return {
        width: 520,
        height: 700,
        autoHideMenuBar: true,
        icon: getWindowIcon(),
        webPreferences: {
            partition: SHARED_PARTITION,
            preload: getGuestPreloadPath(),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    }
}

export function openCleanGoogleAuthWindow(
    targetUrl = 'https://accounts.google.com/ServiceLogin?continue=https%3A%2F%2Fgemini.google.com%2Fapp',
    openerWc?: Electron.WebContents
): void {
    const parsedTarget = parseHttpUrl(targetUrl)
    if (!parsedTarget) return

    setupSharedSessionUserAgent()

    if (googleAuthWindow && !googleAuthWindow.isDestroyed()) {
        showAndFocusWindow(googleAuthWindow)
        return
    }

    const win = new BrowserWindow({
        ...createGoogleAuthWindowOptions(),
        title: 'Google 登录'
    })
    googleAuthWindow = win
    browserWindows.add(win)
    win.setMenuBarVisibility(false)

    // 不注册任何脚本注入处理器，确保 Google 登录页仅运行最小权限 guest.js
    win.webContents.setWindowOpenHandler((d) => {
        if (d.url === 'about:blank' || isGoogleAuthUrl(d.url, true)) {
            return { action: 'allow', overrideBrowserWindowOptions: createGoogleAuthWindowOptions() }
        }
        openBrowserWindowInternal(d.url)
        return { action: 'deny' }
    })

    let completed = false
    const handleHardRejectFallback = (url: string, event?: Electron.Event): boolean => {
        if (completed || !isGoogleHardRejectedUrl(url) || detectSystemBrowser() === null) {
            return false
        }
        event?.preventDefault()
        completed = true
        console.log('[Main] Clean Google auth window hit rejected URL, falling back to external browser')
        if (!win.isDestroyed()) {
            win.close()
        }
        const safeOpener = openerWc && !openerWc.isDestroyed() ? openerWc : undefined
        void externalBrowserAuthService.start({
            targetUrl: url,
            ...(safeOpener ? { targetWcId: safeOpener.id, fallbackReturnUrl: resolveFallbackReturnUrl(safeOpener) } : {})
        })
        return true
    }

    const handleAuthComplete = (url: string): void => {
        if (completed || !isGeminiUrl(url)) return
        completed = true
        if (!win.isDestroyed()) {
            win.close()
        }
        reloadMatchingWebviews(['google.com'], 'import', url, openerWc)
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('gemini-account-switched', url)
        }
    }

    win.webContents.on('will-navigate', (event, url) => {
        handleHardRejectFallback(url, event)
    })
    win.webContents.on('will-redirect', (event, url) => {
        handleHardRejectFallback(url, event)
    })
    win.webContents.on('did-navigate', (_event, url) => {
        if (handleHardRejectFallback(url)) return
        handleAuthComplete(url)
    })
    win.webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (isMainFrame) handleAuthComplete(url)
    })

    win.on('closed', () => {
        browserWindows.delete(win)
        if (googleAuthWindow === win) {
            googleAuthWindow = null
        }
        if (!completed) {
            void hasGoogleLoginCookie().then((signedIn) => {
                if (signedIn) {
                    reloadMatchingWebviews(['google.com'], 'import', undefined, openerWc)
                }
            }).catch(() => {})
        }
    })

    void win.loadURL(parsedTarget.href).catch((err) => {
        console.error('[Main] Failed to load clean Google auth window:', err)
    })
    showAndFocusWindow(win)
}

export function createWindow(): void {
    setupSharedSessionUserAgent()

    const createdWindow = new BrowserWindow({
        width: 1400,
        height: 900,
        // 工作台统一最小宽度 1100px，低于四栏底线时由渲染层自动收起左栏适配。
        minWidth: MAIN_MIN_WIDTH_SINGLE,
        minHeight: 700,
        // 启动时先隐藏窗口，待 ready-to-show（首帧渲染完成）后再 show，
        // 避免窗口立即显示透明背景在 Windows 上合成成黑色导致的启动黑屏。
        // 底色与 titleBarOverlay 一致作为兜底，防止透明合成黑屏。
        show: false,
        autoHideMenuBar: true,
        frame: false,
        ...(process.platform === 'darwin'
            ? {
                // trafficLightPosition 只在 titleBarStyle: 'hidden' 下生效（hiddenInset 会强制内嵌位置）
                titleBarStyle: 'hidden' as const,
                // 红绿灯圆圈中心 ≈ 设定值 + ~6.5：y=20 使圆心落在 52px 标题栏中央（≈26），
                // x=12 保持 macOS 标准左边距（贴近 hiddenInset 的观感）。
                trafficLightPosition: { x: 12, y: 20 }
            }
            : process.platform === 'win32'
              ? {
                  // Windows 使用 renderer 自绘三键与原生 app-region 拖动：
                  // 标题栏空白区按非客户区命中，OS 可见原生 move，支持拖拽贴靠
                  // （snap）与拖拽到顶最大化；最大化走系统原生 zoom。
                  // 此处不能设置 titleBarStyle: hidden，否则顶部会被非客户区
                  // 命中整行接管，webview 等嵌入区域的行为回归未验证，保持现状。
                }
              : {
                titleBarStyle: 'hidden' as const,
                titleBarOverlay: {
                    color: themedWindowBackground('main'),
                    symbolColor: appearanceThemeService?.getState().resolvedTheme === 'dark' ? '#f4f4f5' : '#333333',
                    height: 38
                }
            }),
        backgroundColor: themedWindowBackground('main'),
        icon: getWindowIcon(),
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: true,
            partition: 'persist:shared',
            plugins: true
        }
    })
    mainWindow = createdWindow

    createdWindow.on('closed', () => {
        if (mainWindow === createdWindow) mainWindow = null
    })

    startSummaryPromptsWatcher(mainWindow)

    mainWindow.on('ready-to-show', () => {
        console.log('[Main] ready-to-show fired')
        mainWindow?.show()
    })

    // 原生 maximize/unmaximize 状态广播给渲染层：Windows 贴靠（snap）、拖拽到顶
    // 等 OS 发起的最大化同样命中这两个事件，渲染层的最大化按钮图标由此与 OS
    // zoom 状态严格同步（屏幕坐标启发式在贴靠布局下会误判）。
    if (process.platform === 'win32') {
        mainWindow.on('maximize', () => {
            if (!mainWindow?.isDestroyed()) mainWindow?.webContents.send('window-zoom-state', true)
        })
        mainWindow.on('unmaximize', () => {
            if (!mainWindow?.isDestroyed()) mainWindow?.webContents.send('window-zoom-state', false)
        })
    }

    mainWindow.on('close', (e) => {
        if (!isQuitting) {
            e.preventDefault()
            const window = mainWindow
            if (!window || window.isDestroyed()) return
            window.webContents.send('app:window-close-requested')
            const responseHandler = (event: Electron.IpcMainEvent, allow: unknown): void => {
                if (event.sender !== window.webContents) return
                cleanup()
                if (allow !== true) return
                if (!window.isDestroyed() && !getIsQuitting()) window.hide()
            }
            const timeout = setTimeout(() => {
                console.warn('[Main] Main window close flush timed out')
                cleanup()
            }, 5000)
            const cleanup = (): void => {
                clearTimeout(timeout)
                ipcMain.removeListener('app:window-close-response', responseHandler)
            }
            ipcMain.once('app:window-close-response', responseHandler)
        }
    })

    // 主窗口 hide/show 事件广播给渲染层：隐藏后对显示中的模型启动 15min
    // 休眠倒计时，重新显示时立即唤醒。监听 BrowserWindow 事件可覆盖 close、
    // 托盘、ready-to-show 等全部路径，无需在每个 IPC handler 内广播。
    mainWindow.on('hide', () => {
        mainWindow?.webContents.send('window-visibility', false)
    })
    mainWindow.on('show', () => {
        mainWindow?.webContents.send('window-visibility', true)
    })

    // 捕获 Renderer 的控制台日志，以便在终端中排查黑屏报错
    mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
        // 丢弃网络嗅探器全量响应体日志，避免主进程 stdout 缓冲膨胀
        if (typeof message === 'string' && message.startsWith('NETWORK_RESPONSE:')) return
        const levels = ['DEBUG', 'INFO', 'WARNING', 'ERROR']
        console.log(`[Renderer ${levels[level] || 'LOG'}] ${message} (${sourceId}:${line})`)
    })

    // HTML 预览在跨源 sandbox iframe 中，右键事件不会冒泡到宿主 renderer。
    // 由主进程接收 iframe 选区，再交给宿主自绘菜单显示划词 AI 操作。
    mainWindow.webContents.on('context-menu', (event, params) => {
        if (!params.frameURL.startsWith(`${WORKBENCH_FILE_SCHEME}://`)) return
        if (!mainWindow || mainWindow.isDestroyed()) return

        const selectedText = params.selectionText.trim()
        const isImage = params.mediaType === 'image' || params.hasImageContents
        if (!selectedText && !isImage) return

        event.preventDefault()
        const cursor = screen.getCursorScreenPoint()
        const bounds = mainWindow.getContentBounds()
        mainWindow.webContents.send('workbench:html-contextmenu', {
            x: Math.max(0, Math.round(cursor.x - bounds.x)),
            y: Math.max(0, Math.round(cursor.y - bounds.y)),
            selectedText,
            image: isImage && params.srcURL
                ? { srcURL: params.srcURL, x: params.x, y: params.y }
                : undefined
        })
    })


    mainWindow.webContents.setWindowOpenHandler((details) => {
        console.log('[Main] mainWindow setWindowOpenHandler:', logUrlHost(details.url))
        openBrowserWindowInternal(details.url)
        return { action: 'deny' }
    })

    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
        console.log('[Main] Loading Dev URL:', process.env['ELECTRON_RENDERER_URL'])
        mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL']).catch(err => {
            console.error('[Main] Failed to load DEV URL:', err)
        })
    } else {
        mainWindow.loadFile(join(__dirname, '../renderer/index.html')).catch(err => {
            console.error('[Main] Failed to load index.html:', err)
        })
    }

    attachGuestPreloadGuard(mainWindow.webContents)
    mainWindow.webContents.on('did-attach-webview', (_event, webContents) => {
        console.log('[Main] did-attach-webview 触发, wcId:', webContents.id)
        registerWebviewHandlers(webContents)
    })
}

/**
 * 为挂载到任意宿主窗口的 Webview 注册通用事件处理器：
 * - 右键上下文菜单
 * - Google 账号认证流程检测与自动刷新
 * - 链接拦截脚本注入（外部链接通过 shell.openExternal 在系统浏览器打开）
 * - Webview 内部弹窗拦截
 *
 * 同时适用于主窗口和快捷弹窗，避免重复逻辑。
 */
export function registerWebviewHandlers(webContents: Electron.WebContents): void {
    // 幂等守卫：同一 webContents 只注册一次，避免 re-attach（OAuth 重定向/guest 重 parent）时
    // 监听线性累积导致内存与 CPU 增长
    if (registeredWebContentsSet.has(webContents)) {
        if (process.env.NODE_ENV === 'development') {
            console.log('[Main][WebviewHandlers] 已注册，跳过重复注册 wcId:', webContents.id)
        }
        return
    }
    registeredWebContentsSet.add(webContents)

    setupContextMenu(webContents)
    setupHtmlFullscreenLinkage(webContents)

    // 页面内查找快捷键转发：Webview 内部聚焦时，渲染层 window.onkeydown 收不到按键，
    // 由主进程 before-input-event 识别 wcId 并通知所属宿主窗口弹出/关闭对应卡片的查找框
    webContents.on('before-input-event', (event, input) => {
        // Agent 控制期键盘封锁：CDP Input.insertText 不经过 before-input-event（合成输入），
        // 此拦截只影响真实用户键盘。必须在 keyDown 过滤前执行——可打印字符以 char 事件
        // 类型到达，只拦 keyDown 会漏掉实际文本输入。Escape 不吞——转发为接管释放。
        const browserUse = getBrowserUseService()
        if (browserUse?.isKeyboardBlocked(webContents.id)) {
            event.preventDefault()
            if (input.type === 'keyDown' && !input.control && !input.meta && !input.alt && !input.shift && input.key === 'Escape') {
                browserUse.forwardEscapeAsRelease(webContents.id)
            }
            return
        }
        if (input.type !== 'keyDown') return
        const owner = BrowserWindow.fromWebContents(webContents.hostWebContents ?? webContents) || mainWindow
        if (!owner || owner.isDestroyed() || webContents.isDestroyed()) return

        // 浏览器保留键（Ctrl+T/W/Shift+T/Tab/1…9、F12 等）：网页拿不到按键，
        // 由主进程直接拦截并转发宿主窗口执行面板命令；仅浏览器型面板生效，
        // AI 平台面板保持原生按键语义不变。页面优先键（F5/Ctrl+L 等）不在这里拦截，
        // 由 guest preload 按「网页未 preventDefault」判定后经 guest:browser-command 回流。
        if (getWebviewKind(webContents.id) === 'browser') {
            const reserved = matchBrowserShortcut(
                {
                    key: input.key || '',
                    code: input.code || '',
                    control: input.control === true,
                    meta: input.meta === true,
                    alt: input.alt === true,
                    shift: input.shift === true
                },
                'reserved'
            )
            if (reserved) {
                event.preventDefault()
                owner.webContents.send('webview:browser-command', {
                    wcId: webContents.id,
                    command: reserved
                })
                return
            }
        }

        if (
            (input.control || input.meta) &&
            !input.alt &&
            !input.shift &&
            (input.key.toLowerCase() === 'f' || input.code === 'KeyF')
        ) {
            event.preventDefault()
            owner.webContents.send('webview:find-shortcut', {
                wcId: webContents.id,
                action: 'open' as const
            })
            return
        }

        if (!input.control && !input.meta && !input.alt && !input.shift && input.key === 'Escape') {
            owner.webContents.send('webview:find-shortcut', {
                wcId: webContents.id,
                action: 'close' as const
            })
            return
        }

        // 页面缩放快捷键（对齐 Chrome：Ctrl+= / Ctrl+- / Ctrl+0）：
        // webview 内聚焦时宿主 window.onkeydown 收不到按键，与查找框同一转发通道；
        // 仅浏览器型面板响应，AI 平台面板保持原生（不拦截，交由页面自身处理）。
        if ((input.control || input.meta) && !input.alt && !input.shift) {
            const key = input.key
            const code = input.code || ''
            let zoomAction: 'in' | 'out' | 'reset' | null = null
            if (key === '=' || key === '+' || code === 'NumpadAdd') zoomAction = 'in'
            else if (key === '-' || key === '_' || code === 'NumpadSubtract') zoomAction = 'out'
            else if (key === '0' || code === 'Numpad0' || code === 'Digit0') zoomAction = 'reset'
            if (zoomAction && getWebviewKind(webContents.id) === 'browser') {
                event.preventDefault()
                owner.webContents.send('webview:zoom-gesture', {
                    wcId: webContents.id,
                    action: zoomAction
                })
            }
        }
    })

    // 当用户完成账号切换后，自动刷新页面以应用新的 session cookie
    let isInGoogleAuthFlow = false
    let authFlowStartTime = 0 // 进入认证流程的时间戳
    const AUTH_MIN_DURATION = 800 // 最少停留 800ms 才认为是真正的账号切换（立即重定向约 500ms）

    webContents.on('will-navigate', (e, url) => {
        console.log('[Main][DEBUG] will-navigate:', logUrlHost(url), '| isInAuthFlow:', isInGoogleAuthFlow)
        if (isGoogleAuthPage(url)) {
            getBrowserUseService()?.detachDebuggerIfAttached(webContents.id)
        }
        if (webContents.getType() === 'webview' && isGoogleHardRejectedUrl(url) && detectSystemBrowser() !== null) {
            e.preventDefault()
            console.log('[Main] Google auth rejected in webview, falling back to external browser, wcId:', webContents.id)
            void externalBrowserAuthService.start({
                targetUrl: url,
                targetWcId: webContents.id,
                fallbackReturnUrl: resolveFallbackReturnUrl(webContents)
            })
            return
        }
        if (parseHttpUrl(url)?.hostname === 'accounts.google.com') {
            isInGoogleAuthFlow = true
            authFlowStartTime = Date.now()
            console.log('[Main] ✅ Entered Google Auth flow, wcId:', webContents.id)
        }
    })

    webContents.on('did-navigate', (_e, url) => {
        console.log('[Main][DEBUG] did-navigate:', logUrlHost(url), '| isInAuthFlow:', isInGoogleAuthFlow)
        if (!isGoogleAuthPage(url)) {
            externalBrowserAuthService.clearDismissedWebContents(webContents.id)
        } else if (webContents.getType() === 'webview') {
            const hardRejected = isGoogleHardRejectedUrl(url)
            const currentAuthStatus = externalBrowserAuthService.getStatus()
            const authBusy = currentAuthStatus.phase === 'waiting_browser' || currentAuthStatus.phase === 'extracting'

            if (!authBusy && hardRejected && detectSystemBrowser() !== null) {
                console.log('[Main] Google auth rejected landed in webview, falling back to external browser, wcId:', webContents.id)
                void externalBrowserAuthService.start({
                    targetUrl: url,
                    targetWcId: webContents.id,
                    fallbackReturnUrl: resolveFallbackReturnUrl(webContents)
                })
            }
        }
        if (isInGoogleAuthFlow && isGeminiUrl(url)) {
            const duration = Date.now() - authFlowStartTime
            console.log('[Main][DEBUG] Auth flow duration:', duration, 'ms')

            if (duration >= AUTH_MIN_DURATION) {
                console.log('[Main] ✅ Auth flow completed! Duration:', duration, 'ms, reloading...')
                isInGoogleAuthFlow = false

                const switchedUrl = url
                console.log('[Main] ✅ Switched account URL:', logUrlHost(switchedUrl))

                setTimeout(() => {
                    try {
                        console.log('[Main] ✅ Reloading now, wcId:', webContents.id)
                        webContents.reload()

                        setTimeout(() => {
                            if (mainWindow && !mainWindow.isDestroyed()) {
                                console.log('[Main] ✅ Notifying renderer to save Gemini account URL:', logUrlHost(switchedUrl))
                                mainWindow.webContents.send('gemini-account-switched', switchedUrl)
                            }
                        }, 2000)
                    } catch (err) {
                        console.error('[Main] Failed to reload after auth:', err)
                    }
                }, 500)
            } else {
                console.log('[Main][DEBUG] Auth flow too short (', duration, 'ms), ignoring - likely a redirect')
                isInGoogleAuthFlow = false
            }
        }
    })

    // 仅针对凭证在 localStorage 的平台（如 DeepSeek / Kimi），在已有页面加载/SPA 导航后
    // 被动采集登录态并刷新持久化缓存，不额外建窗。
    let authCaptureTimer: ReturnType<typeof setTimeout> | null = null
    const scheduleAuthCapture = (): void => {
        if (webContents.isDestroyed()) return
        const url = webContents.getURL()
        const isStorageAuthOrigin = Object.values(platformAuthStorage).some(cfg =>
            cfg.origins.some(origin => url.startsWith(origin))
        )
        if (!isStorageAuthOrigin) return
        if (authCaptureTimer) clearTimeout(authCaptureTimer)
        authCaptureTimer = setTimeout(() => {
            authCaptureTimer = null
            if (!webContents.isDestroyed()) {
                void authStateService.captureFromWebContents(webContents)
            }
        }, 800)
    }

    webContents.on('did-navigate-in-page', (_e, url, isMainFrame) => {
        if (isMainFrame) {
            scheduleAuthCapture()
            console.log('[Main][DEBUG] did-navigate-in-page:', logUrlHost(url), '| isInAuthFlow:', isInGoogleAuthFlow)
            if (isInGoogleAuthFlow && isGeminiUrl(url)) {
                const duration = Date.now() - authFlowStartTime
                if (duration >= AUTH_MIN_DURATION) {
                    console.log('[Main] ✅ Auth flow completed (in-page)! Duration:', duration, 'ms, reloading...')
                    isInGoogleAuthFlow = false
                    setTimeout(() => {
                        try {
                            webContents.reload()
                        } catch (err) {
                            console.error('[Main] Failed to reload after auth (in-page):', err)
                        }
                    }, 500)
                } else {
                    console.log('[Main][DEBUG] Auth flow too short (in-page), ignoring')
                    isInGoogleAuthFlow = false
                }
            }
        }
    })

    // 注入脚本（仅向主框架 mainFrame 注入，避免第三方防爬或安全检测 iframe 动态销毁导致 0xC0000005 崩溃）
    // 每个文档只真正注入一次：dom-ready 是最早可用时机，did-finish-load 与 attach-timeout 仅作兜底重试。
    // 用 generation 区分文档，避免上一次注入的结果在导航后误标当前文档已就绪；
    // 注入进行中收到的触发会排队，等当前这次结束后补跑。
    // 跳过 about:blank 等非 http(s) 文档，避免初始空白页与休眠态产生无效注入。
    let documentGeneration = 0
    let injectedGeneration = -1
    let injectInFlight = false
    let pendingSource: string | null = null

    const tryInject = async (source: string): Promise<void> => {
        if (injectedGeneration === documentGeneration) return
        if (injectInFlight) {
            // 上一次注入尚未返回（可能是旧文档），记录本次触发，等它结束后再补一次
            pendingSource = source
            return
        }
        if (webContents.isDestroyed()) return
        const currentUrl = webContents.getURL()
        if (!currentUrl.startsWith('http') || isGoogleAuthPage(currentUrl)) return
        if (!webContents.mainFrame) return
        const generation = documentGeneration
        injectInFlight = true
        try {
            // 浏览器型面板注入 browser 模式（不安装链接拦截）；类型未登记时按默认 ai 模式注入，
            // 后续登记为 browser 时由 registerWebviewKind 的竞态关闭脚本兜底放行。
            const injectMode = getWebviewKind(webContents.id) === 'browser' ? 'browser' : 'ai'
            const result = await webContents.mainFrame.executeJavaScript(getWebviewClickInterceptorScript(injectMode), true)
            if (result === 'injected' || result === 'skip') {
                injectedGeneration = generation
            }
            if (result === 'injected') {
                console.log(`[Main] webview inject: ${webContents.id} source=${source}`)
            }
        } catch (err) {
            // 忽略主框架加载过程中的轻微错位
        } finally {
            injectInFlight = false
            const queued = pendingSource
            pendingSource = null
            if (queued) {
                void tryInject(queued)
            }
        }
    }

    // dom-ready 代表新文档就绪，重置后立即尝试注入；
    // did-finish-load 只在 dom-ready 注入未成功时补一次，避免每次导航都空转。
    webContents.on('dom-ready', () => {
        documentGeneration += 1
        void tryInject('dom-ready')
    })
    webContents.on('did-finish-load', () => {
        void tryInject('did-finish-load')
        scheduleAuthCapture()
    })
    const attachTimer = setTimeout(() => {
        void tryInject('attach-timeout')
    }, 3000)
    webContents.once('destroyed', () => {
        clearTimeout(attachTimer)
        unregisterWebviewKind(webContents.id)
        externalBrowserAuthService.clearDismissedWebContents(webContents.id)
        if (authCaptureTimer) {
            clearTimeout(authCaptureTimer)
            authCaptureTimer = null
        }
    })

    webContents.on('console-message', (_e, _level, message) => {
        if (typeof message !== 'string') return
        // 丢弃网络嗅探器的全量响应体日志，避免主进程控制台缓冲区与内存膨胀
        // （嗅探器本身已在生产环境禁用，此处为兜底，防止 dev 误注入后泄漏到生产）
        if (message.startsWith('NETWORK_RESPONSE:')) return
        if (message.startsWith('__MM_LOG__:')) {
            console.log('[Webview]', webContents.id, message.substring(9))
            return
        }
        if (message.startsWith('__MM_ZOOM_WHEEL__:')) {
            // Ctrl+滚轮缩放步数（触控板捏合合成 ctrl+wheel 同源覆盖）：
            // 仅浏览器型面板转发——AI 平台面板不引入浏览器缩放语义，
            // 但注入脚本已 preventDefault，站点级 ctrl+wheel 自定义行为在两类面板下
            // 统一让位（该手势在 AI 站点上本就极少有原生绑定）。
            if (getWebviewKind(webContents.id) !== 'browser') return
            const steps = Number.parseInt(message.substring(18), 10)
            if (!Number.isFinite(steps) || steps === 0) return
            const owner = BrowserWindow.fromWebContents(webContents.hostWebContents ?? webContents) || mainWindow
            if (!owner || owner.isDestroyed()) return
            owner.webContents.send('webview:zoom-gesture', {
                wcId: webContents.id,
                steps
            })
            return
        }
        if (message.startsWith('__OPEN_LINK__:')) {
            // 格式：`1|url`（target=_blank）或 `0|url`（普通链接）；旧格式无前缀时按普通链接处理
            const payload = message.substring(14)
            const sepIdx = payload.indexOf('|')
            const isBlankTarget = sepIdx > 0 && payload.charAt(0) === '1'
            const url = sepIdx > 0 ? payload.substring(sepIdx + 1) : payload
            console.log('[Webview]', webContents.id, 'open link:', logUrlHost(url))

            // 登录/认证 URL：优先在应用内纯净 Google 登录窗口完成；若命中风控拦截页再自动回退外部浏览器
            if (isGoogleAuthUrl(url, true)) {
                console.log('[Main] Auth URL detected, opening in-app clean Google auth window:', logUrlHost(url))
                openCleanGoogleAuthWindow(url, webContents)
            } else if (getWebviewKind(webContents.id) === 'browser') {
                // 浏览器型面板：外链不再送系统浏览器，转发给渲染层按面板内标签语义处理
                // （target=_blank → 面板内新开标签；普通链接 → 当前标签内导航）。
                const owner = BrowserWindow.fromWebContents(webContents.hostWebContents ?? webContents) || mainWindow
                if (owner && !owner.isDestroyed()) {
                    owner.webContents.send('webview:open-link-internal', {
                        wcId: webContents.id,
                        url,
                        newTab: isBlankTarget,
                        source: getBrowserUseService()?.isOverlayActive(webContents.id) ? 'agent' : 'user'
                    })
                }
            } else {
                // AI 面板外链：自由工作台存在浏览器面板时路由到面板内新开标签，否则系统浏览器
                if (!routeExternalLinkToFreeBrowser(url, webContents)) {
                    openBrowserWindowInternal(url)
                }
            }
        }

        if (message.startsWith('__OPEN_LINK_TAB__:')) {
            // 浏览器型面板修饰键点击信号（P0-4）：`bg|url`（Ctrl/中键，后台）或 `fg|url`（Ctrl+Shift，前台）。
            // 与 setWindowOpenHandler 的 disposition 通道语义一致，共用同一渲染层路由事件。
            if (getWebviewKind(webContents.id) !== 'browser') return
            const payload = message.substring(18)
            const sepIdx = payload.indexOf('|')
            if (sepIdx <= 0) return
            const background = payload.charAt(0) === 'b'
            const url = payload.substring(sepIdx + 1)
            if (!/^https?:\/\//i.test(url)) return
            const owner = BrowserWindow.fromWebContents(webContents.hostWebContents ?? webContents) || mainWindow
            if (!owner || owner.isDestroyed()) return
            owner.webContents.send('webview:open-link-internal', {
                wcId: webContents.id,
                url,
                newTab: true,
                background,
                source: getBrowserUseService()?.isOverlayActive(webContents.id) ? 'agent' : 'user'
            })
        }
    })

    webContents.on('did-create-window', (childWindow, details) => {
        console.log('[Main] webview did-create-window:', logUrlHost(details?.url || ''))
        // ChatGPT/Grok 的下载按钮会把 blob 图片/产物甩进新窗口。批量生图或受控下载期间，
        // 新窗口的 will-download 不属于原 Webview 的 wcId，上下文无法命中；
        // 这里在窗口展示前把 blob 转回原 Webview 下载并关闭子窗口。
        if (hasActiveNativeDownloadContext(webContents.id) || getBrowserUseService()?.isControlledDownloadActive(webContents.id)) {
            const downloadBlobAndClose = (targetUrl: string): boolean => {
                if (!/^(blob:|data:)/i.test(targetUrl)) return false
                setImmediate(() => {
                    if (!webContents.isDestroyed()) {
                        webContents.downloadURL(targetUrl)
                    }
                    if (!childWindow.isDestroyed()) {
                        childWindow.close()
                    }
                })
                return true
            }
            if (downloadBlobAndClose(details?.url || '')) return
            // 部分平台先开 about:blank 再写入 blob URL。
            if (!details?.url || details.url === 'about:blank') {
                childWindow.webContents.on('did-navigate', (_event, url) => {
                    downloadBlobAndClose(url)
                })
            }
        }
        browserWindows.add(childWindow)
        childWindow.setMenuBarVisibility(false)
        showAndFocusWindow(childWindow)

        const openerIsGoogle = isGoogleCookieDomain(parseHttpUrl(webContents.getURL())?.hostname ?? '')
        let enteredGoogleAuth = isGoogleAuthUrl(details?.url || '', true)
        let completed = false

        const inspectChildUrl = (url: string): void => {
            if (
                detectSystemBrowser() !== null &&
                !completed &&
                isGoogleHardRejectedUrl(url)
            ) {
                completed = true
                if (!childWindow.isDestroyed()) {
                    childWindow.close()
                }
                if (webContents.getType() === 'webview') {
                    void externalBrowserAuthService.start({
                        targetUrl: url,
                        targetWcId: webContents.id,
                        fallbackReturnUrl: resolveFallbackReturnUrl(webContents)
                    })
                }
                return
            }
            if (isGoogleAuthUrl(url, true)) {
                enteredGoogleAuth = true
                return
            }
            if (enteredGoogleAuth && isGeminiUrl(url) && !completed) {
                completed = true
                if (!childWindow.isDestroyed()) {
                    childWindow.close()
                }
                reloadMatchingWebviews(['google.com'], 'import', url, webContents)
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('gemini-account-switched', url)
                }
            }
        }

        childWindow.webContents.on('will-navigate', (_e, url) => inspectChildUrl(url))
        childWindow.webContents.on('will-redirect', (_e, url) => inspectChildUrl(url))
        childWindow.webContents.on('did-navigate', (_e, url) => inspectChildUrl(url))

        childWindow.on('closed', () => {
            browserWindows.delete(childWindow)
            if (openerIsGoogle && enteredGoogleAuth && !completed) {
                void hasGoogleLoginCookie().then((signedIn) => {
                    if (signedIn) {
                        reloadMatchingWebviews(['google.com'], 'import', undefined, webContents)
                    }
                }).catch(() => {})
            }
        })

        childWindow.webContents.setWindowOpenHandler((d) => {
            if (d.url === 'about:blank' || isGoogleAuthUrl(d.url, true)) {
                return { action: 'allow', overrideBrowserWindowOptions: createGoogleAuthWindowOptions() }
            }
            openBrowserWindowInternal(d.url)
            return { action: 'deny' }
        })
    })

    webContents.setWindowOpenHandler((details) => {
        console.log('[Main] webview setWindowOpenHandler:', logUrlHost(details.url))
        if (hasActiveNativeDownloadContext(webContents.id) && /^(blob:|data:)/i.test(details.url)) {
            console.log('[Main] webview batch image download intercept:', details.url.slice(0, 80))
            setImmediate(() => {
                if (!webContents.isDestroyed()) {
                    webContents.downloadURL(details.url)
                }
            })
            return { action: 'deny' }
        }
        // ChatGPT 分支会话原本在新标签页加载；改为替换当前 Webview 的会话
        let isChatGPTBranch = false
        try {
            const source = new URL(webContents.getURL())
            const target = new URL(details.url)
            isChatGPTBranch = source.origin === 'https://chatgpt.com' &&
                target.origin === source.origin &&
                /^\/branch\/[^/]+\/[^/]+\/?$/.test(target.pathname)
        } catch {
            // 非 HTTP 页面或无效 URL 不作为 ChatGPT 分支处理
        }

        if (isChatGPTBranch) {
            setImmediate(() => {
                if (!webContents.isDestroyed()) {
                    void webContents.loadURL(details.url).catch((error) => {
                        console.error('[Main] Failed to navigate to ChatGPT branch:', error)
                    })
                }
            })
            return { action: 'deny' }
        }

        // Gemini 多账号切换链接（如 /u/1/app 或 ?authuser=1）改为当前 Webview 原地切换
        let isGeminiAccountSwitch = false
        try {
            const source = new URL(webContents.getURL())
            const target = new URL(details.url)
            isGeminiAccountSwitch =
                source.origin === 'https://gemini.google.com' &&
                target.origin === 'https://gemini.google.com' &&
                (/^\/u\/\d+(\/|$)/.test(target.pathname) || target.searchParams.has('authuser'))
        } catch {
            // 非 HTTP 页面或无效 URL 不作为 Gemini 账号切换处理
        }

        if (isGeminiAccountSwitch) {
            const switchedUrl = details.url
            setImmediate(() => {
                if (!webContents.isDestroyed()) {
                    void webContents.loadURL(switchedUrl).catch((error) => {
                        console.error('[Main] Failed to switch Gemini account:', error)
                    })
                }
                if (mainWindow && !mainWindow.isDestroyed()) {
                    mainWindow.webContents.send('gemini-account-switched', switchedUrl)
                }
            })
            return { action: 'deny' }
        }

        if (isGooglePassiveOrAuthUserSwitchUrl(details.url)) {
            const switchedUrl = details.url
            setImmediate(() => {
                if (!webContents.isDestroyed()) {
                    void webContents.loadURL(switchedUrl).catch((error) => {
                        console.error('[Main] Failed to load Google passive/authuser switch:', error)
                    })
                }
            })
            return { action: 'deny' }
        }

        if (details.url === 'about:blank') {
            const currentUrl = webContents.getURL()
            const sourceHost = parseHttpUrl(currentUrl)?.hostname ?? ''
            const isCurrentGoogle = sourceHost === 'google.com' || sourceHost.endsWith('.google.com')
            if (isCurrentGoogle) {
                console.log('[Main] Allowing clean popup window for Google about:blank auth')
                return { action: 'allow', overrideBrowserWindowOptions: createGoogleAuthWindowOptions() }
            }
            return { action: 'deny' }
        }

        if (isGoogleAuthUrl(details.url, true)) {
            console.log('[Main] Allowing clean popup window for Google Auth:', logUrlHost(details.url))
            return { action: 'allow', overrideBrowserWindowOptions: createGoogleAuthWindowOptions() }
        }

        // 浏览器型面板：window.open / target=_blank 弹窗转面板内新开标签（渲染层路由），
        // 与点击拦截器的 __OPEN_LINK__ 浏览器分支保持同一语义。
        if (getWebviewKind(webContents.id) === 'browser') {
            if (/^(blob:|data:)/i.test(details.url)) {
                setImmediate(() => {
                    if (!webContents.isDestroyed()) {
                        webContents.downloadURL(details.url)
                    }
                })
                return { action: 'deny' }
            }
            const owner = BrowserWindow.fromWebContents(webContents.hostWebContents ?? webContents) || mainWindow
            if (owner && !owner.isDestroyed()) {
                // disposition 透传（Chrome 对齐）：background-tab（Ctrl/中键点击）后台打开，
                // 其余（普通 target=_blank、Ctrl+Shift+点击、window.open）前台打开。
                // Electron 45 拿不到 disposition 的窗口期退化为前台打开，其余语义不受影响。
                owner.webContents.send('webview:open-link-internal', {
                    wcId: webContents.id,
                    url: details.url,
                    newTab: true,
                    background: details.disposition === 'background-tab',
                    source: getBrowserUseService()?.isOverlayActive(webContents.id) ? 'agent' : 'user'
                })
            }
            return { action: 'deny' }
        }

        // 外部链接：自由工作台存在浏览器面板时路由到面板内新开标签，
        // 否则交给系统默认浏览器，仍阻止 Webview 内创建弹窗。
        if (!routeExternalLinkToFreeBrowser(details.url, webContents)) {
            openBrowserWindowInternal(details.url)
        }
        return { action: 'deny' }
    })
}

export function createQuickWindow(store: Store<Record<string, unknown>>): void {
    if (quickWindow) return
    const savedSize = store.get('quickWindowSize')
    const workArea = screen.getPrimaryDisplay().workAreaSize
    const minWidth = Math.min(320, workArea.width)
    const minHeight = Math.min(550, workArea.height)
    let width = 800
    let height = 600
    if (typeof savedSize === 'object' && savedSize !== null &&
        'width' in savedSize && typeof savedSize.width === 'number' && Number.isFinite(savedSize.width) && savedSize.width > 0 &&
        'height' in savedSize && typeof savedSize.height === 'number' && Number.isFinite(savedSize.height) && savedSize.height > 0) {
        width = Math.round(savedSize.width)
        height = Math.round(savedSize.height)
    }
    width = Math.min(workArea.width, Math.max(minWidth, width))
    height = Math.min(workArea.height, Math.max(minHeight, height))
    quickWindow = new BrowserWindow({
        width,
        height,
        minWidth,
        minHeight,
        show: false,
        frame: false,
        alwaysOnTop: false,
        skipTaskbar: false,
        backgroundColor: themedWindowBackground('aux'),
        icon: getWindowIcon(),
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: true,
            partition: 'persist:shared',
            plugins: true
        }
    })
    quickWindowReady = false
    quickWindowShowRequested = false

    const win = quickWindow
    const showRequestedQuickWindow = (): void => {
        if (quickWindow !== win || win.isDestroyed() || !quickWindowShowRequested) return
        quickWindowShowRequested = false
        if (quickWindowFocusRequested) showAndFocusWindow(win)
        else win.show()
    }
    win.once('ready-to-show', () => {
        quickWindowReady = true
        if (quickWindowShowTimer) { clearTimeout(quickWindowShowTimer); quickWindowShowTimer = null }
        showRequestedQuickWindow()
    })
    let lastSavedSize = { width, height }
    const saveSize = (): void => {
        if (win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return
        const bounds = win.getNormalBounds()
        let baseWidth = bounds.width
        if (quickSidebarExpanded) {
            const savedSidebarWidth = store.get('quickSidebarWidth')
            const sidebarWidth = typeof savedSidebarWidth === 'number' && Number.isFinite(savedSidebarWidth) &&
                savedSidebarWidth >= 320 && savedSidebarWidth <= 1200 ? savedSidebarWidth : 420
            // 按 QuickPage 的收起规则，扣除实际侧栏宽度和 4 DIP 分隔条。
            const panelWidth = Math.min(sidebarWidth, Math.max(0, win.getContentSize()[0] - 324)) + 4
            baseWidth = Math.max(minWidth, bounds.width - panelWidth)
        }
        const size = { width: baseWidth, height: bounds.height }
        if (size.width === lastSavedSize.width && size.height === lastSavedSize.height) return
        try {
            store.set('quickWindowSize', size)
            lastSavedSize = size
        } catch {
            // 保留上次成功保存的尺寸，下次隐藏/关闭或调整结束时重试。
            console.warn('[QuickWindow] 无法保存窗口尺寸')
        }
    }
    // Windows/macOS 在用户完成拖动后才触发，避免拖动过程中频繁写配置。
    win.on('resized', saveSize)

    let blurHideTimeout: ReturnType<typeof setTimeout> | null = null
    let activeSheetCount = 0
    let waitingModalRelease = false

    const cancelBlurHide = (): void => {
        if (blurHideTimeout) clearTimeout(blurHideTimeout)
        blurHideTimeout = null
        waitingModalRelease = false
    }

    const hasActiveModalDialog = (): boolean => {
        if (activeSheetCount > 0 || !win.isEnabled()) return true
        for (const [preview, owner] of backgroundPreviewOwners) {
            if (owner === win && !preview.isDestroyed() && preview.isVisible() && !preview.isEnabled()) {
                return true
            }
        }
        return false
    }

    // 未固定时失焦隐藏；短暂延迟让 Webview 内部或任务网页的焦点切换完成。
    // 打开原生文件选择等模态对话框时，宿主窗口会被系统禁用（或 macOS 处于 sheet 中），期间保持显示。
    const scheduleBlurHide = (): void => {
        if (blurHideTimeout) clearTimeout(blurHideTimeout)
        blurHideTimeout = setTimeout(() => {
            blurHideTimeout = null
            if (win.isDestroyed() || !win.isVisible() || win.isAlwaysOnTop() || win.isFocused()) {
                waitingModalRelease = false
                return
            }
            if (hasActiveModalDialog()) {
                waitingModalRelease = true
                scheduleBlurHide()
                return
            }
            const focusedContents = webContents.getFocusedWebContents()
            if (focusedContents === win.webContents || focusedContents?.hostWebContents === win.webContents) {
                waitingModalRelease = false
                return
            }
            for (const [preview, owner] of backgroundPreviewOwners) {
                if (owner === win && !preview.isDestroyed() && preview.isVisible() &&
                    (preview.isFocused() || focusedContents === preview.webContents || focusedContents?.hostWebContents === preview.webContents)) {
                    waitingModalRelease = false
                    return
                }
            }
            if (waitingModalRelease) {
                // 模态对话框关闭后系统恢复宿主窗口焦点可能晚到一帧，补等一个检测周期再确认。
                waitingModalRelease = false
                scheduleBlurHide()
                return
            }
            win.hide()
        }, 150)
    }
    scheduleQuickBlurHide = scheduleBlurHide
    win.on('blur', scheduleBlurHide)
    win.on('focus', cancelBlurHide)
    win.on('hide', cancelBlurHide)
    win.on('sheet-begin', () => {
        activeSheetCount += 1
        cancelBlurHide()
    })
    win.on('sheet-end', () => {
        activeSheetCount = Math.max(0, activeSheetCount - 1)
        if (activeSheetCount === 0 && !win.isDestroyed() && win.isVisible() && !win.isFocused()) {
            waitingModalRelease = true
            scheduleBlurHide()
        }
    })
    win.on('closed', () => {
        cancelBlurHide()
        scheduleQuickBlurHide = null
    })

    quickWindow.on('close', (e) => {
        saveSize()
        if (!isQuitting) { e.preventDefault(); quickWindow?.hide() }
    })

    quickWindow.on('hide', () => {
        saveSize()
        if (quickWindow && !quickWindow.isDestroyed()) quickWindow.webContents.send('quick:hidden')
    })
    quickWindow.on('show', () => {
        if (quickWindow && !quickWindow.isDestroyed()) quickWindow.webContents.send('quick:shown')
    })
    quickWindow.on('closed', () => { if (quickWindowShowTimer) clearTimeout(quickWindowShowTimer); quickWindowShowTimer = null; quickWindow = null; quickWindowReady = false; quickWindowShowRequested = false; quickSidebarExpanded = false; quickPrimaryWebviews.clear() })

    attachGuestPreloadGuard(quickWindow.webContents)
    quickWindow.webContents.on('did-attach-webview', (_event, webContents) => {
        console.log('[Main] quickWindow did-attach-webview 触发, wcId:', webContents.id)
        registerWebviewHandlers(webContents)
    })

    const hash = 'quick'
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
        void quickWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/#${hash}`)
    } else {
        void quickWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash })
    }
}

export function openDiagnosticsWindow(): void {
    // 生产构建禁止打开诊断窗口：渲染层入口已剔除，主进程再加一道运行时守卫
    if (!is.dev) return
    if (diagnosticsWindow && !diagnosticsWindow.isDestroyed()) {
        if (diagnosticsWindow.isMinimized()) diagnosticsWindow.restore()
        diagnosticsWindow.show()
        diagnosticsWindow.focus()
        return
    }
    diagnosticsWindow = new BrowserWindow({
        width: 900,
        height: 700,
        minWidth: 480,
        minHeight: 400,
        show: false,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: false,
        backgroundColor: themedWindowBackground('aux'),
        icon: getWindowIcon(),
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false,
            webviewTag: false,
            partition: 'persist:shared'
        }
    })
    diagnosticsWindow.on('closed', () => { diagnosticsWindow = null })
    const hash = 'diagnostics'
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
        void diagnosticsWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/#${hash}`)
    } else {
        void diagnosticsWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash })
    }
    diagnosticsWindow.once('ready-to-show', () => {
        diagnosticsWindow?.show()
    })
}

interface PendingContextMenu {
    wc: Electron.WebContents
    owner: BrowserWindow
    params: Electron.ContextMenuParams
    selectedText: string
}

const pendingContextMenus = new Map<number, PendingContextMenu>()

function executeNoteCapture(
    wc: Electron.WebContents,
    owner: BrowserWindow,
    params: Electron.ContextMenuParams,
    selectedText: string,
    mode: 'annotate' | 'excerpt',
    targetPaneId?: string
): void {
    const captureScript = generateNoteCaptureScript()
    const capture = async (): Promise<unknown> => {
        const frame = params.frame ?? wc.mainFrame
        try {
            const result = await frame.executeJavaScript(captureScript)
            if (result && typeof result === 'object' && 'snapshot' in result && result.snapshot) return result
        } catch (error) {
            console.warn('[Notes] 当前框架读取失败，尝试主页面:', error)
        }
        if (frame !== wc.mainFrame) {
            try {
                const result = await wc.mainFrame.executeJavaScript(captureScript)
                if (result && typeof result === 'object' && 'snapshot' in result && result.snapshot) return result
            } catch (error) {
                console.warn('[Notes] 主框架读取失败，尝试 WebContents:', error)
            }
        }
        try { return await wc.executeJavaScript(captureScript) }
        catch (error) { console.error('[Notes] Webview 对话读取失败:', error); return null }
    }
    void capture().then((raw: unknown) => {
        const capture = raw as { title?: string; url?: string; snapshot?: string; sourceContains?: boolean; rect?: { left: number; top: number; right: number; bottom: number }; anchor?: NoteDraft['anchor'] } | null
        if (owner.isDestroyed()) return
        if (!capture?.snapshot?.trim()) {
            owner.webContents.send('annotations:capture-error', { error: '无法读取当前对话' })
            return
        }
        const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim()
        if (!capture.sourceContains && !normalize(capture.snapshot).includes(normalize(selectedText))) {
            owner.webContents.send('annotations:capture-error', { error: '无法在对话快照中找到选中内容' })
            return
        }
        const url = capture.url?.startsWith('https://') && new URL(capture.url).origin === new URL(params.pageURL).origin ? capture.url : params.pageURL
        const parsed = new URL(url)
        const platformNames: Record<string, string> = {
            'chatgpt.com': 'ChatGPT', 'gemini.google.com': 'Gemini', 'grok.com': 'Grok',
            'claude.ai': 'Claude', 'www.perplexity.ai': 'Perplexity', 'arena.ai': 'Arena',
            'www.doubao.com': '豆包', 'yuanbao.tencent.com': '元宝',
            'www.qianwen.com': '千问', 'tongyi.aliyun.com': '千问',
            'chat.deepseek.com': 'DeepSeek', 'kimi.moonshot.cn': 'Kimi', 'www.kimi.com': 'Kimi',
            'chatglm.cn': '智谱清言', 'chat.baidu.com': '文心一言', 'wenxin.baidu.com': '文心一言'
        }
        const request: AnnotationCaptureRequest = {
            mode,
            annotationId: mode === 'annotate' ? randomUUID() : undefined,
            webContentsId: wc.id,
            ...(targetPaneId ? { targetPaneId } : {}),
            platform: platformNames[parsed.hostname] || parsed.hostname,
            title: capture.title || parsed.hostname,
            url,
            snapshot: capture.snapshot,
            quote: selectedText,
            anchor: {
                exact: capture.anchor?.exact || selectedText,
                prefix: capture.anchor?.prefix || '',
                suffix: capture.anchor?.suffix || ''
            },
            rect: capture.rect ?? undefined
        }
        owner.webContents.send('annotations:capture', request)
    }).catch(() => {
        if (!owner.isDestroyed()) owner.webContents.send('annotations:capture-error', { error: '读取当前对话失败' })
    })
}

function setupContextMenu(wc: Electron.WebContents): void {
    wc.on('context-menu', async (_e, params) => {
        const owner = BrowserWindow.fromWebContents(wc.hostWebContents ?? wc) || mainWindow
        if (!owner || owner.isDestroyed() || wc.isDestroyed()) return
        const items: ContextMenuEntry[] = []
        const selectedText = params.selectionText.trim()
        const isBrowserWebview = getWebviewKind(wc.id) === 'browser'
        const canCaptureNote = !isBrowserWebview && Boolean(selectedText) && params.pageURL.startsWith('https://') && (!params.frame || params.frame === wc.mainFrame)

        let hasMindmap = false
        if (canCaptureNote && noteManagerInstance) {
            try {
                // 迁移 A 后导图脱离会话记录：查全局文件库（source = 会话 URL），
                // 旧逻辑查 conversation.mindmaps 恒为空会导致菜单永不出现。
                hasMindmap = await noteManagerInstance.hasMindmapForConversationUrl(params.pageURL)
            } catch (err) {
                console.warn('[ContextMenu] 检查导图失败:', err)
            }
        }
        if (owner.isDestroyed() || wc.isDestroyed()) return

        const isMac = process.platform === 'darwin'
        const cmdOrCtrl = isMac ? '⌘' : 'Ctrl+'

        // ── 浏览器型面板：按 Chrome 的分组与顺序组装菜单 ──
        // 空白处：后退/前进/重新加载 │ 剪藏 │ 检查
        // 链接/图片/选区/输入框各自成组，多上下文命中时按链接→图片→选区顺序合并；
        // 输入框（可编辑）独占编辑组，不再叠加其他组——对齐 Chrome 输入框右键模型。
        if (isBrowserWebview) {
            const sep = (): void => {
                if (items.length && items[items.length - 1] && !('type' in items[items.length - 1])) {
                    items.push({ type: 'separator' })
                }
            }
            const inspectItem = { key: 'inspect', label: '检查', icon: 'code' }

            if (params.isEditable) {
                items.push({
                    key: 'cut',
                    label: '剪切',
                    icon: 'content_cut',
                    shortcut: `${cmdOrCtrl}X`,
                    disabled: !params.editFlags.canCut
                })
                items.push({
                    key: 'copy',
                    label: '复制',
                    icon: 'content_copy',
                    shortcut: `${cmdOrCtrl}C`,
                    disabled: !params.editFlags.canCopy && !selectedText
                })
                items.push({
                    key: 'paste',
                    label: '粘贴',
                    icon: 'content_paste',
                    shortcut: `${cmdOrCtrl}V`,
                    disabled: !params.editFlags.canPaste
                })
                items.push({
                    key: 'select_all',
                    label: '全选',
                    icon: 'select_all',
                    shortcut: `${cmdOrCtrl}A`
                })
            } else {
                let navCanGoBack = false
                let navCanGoForward = false
                if (!params.linkURL && !(params.mediaType === 'image' || params.hasImageContents) && !selectedText) {
                    // 页面空白处：导航组领头（禁用态按 navigationHistory 实时计算）
                    try {
                        navCanGoBack = wc.navigationHistory.canGoBack()
                        navCanGoForward = wc.navigationHistory.canGoForward()
                    } catch {
                        navCanGoBack = false
                        navCanGoForward = false
                    }
                    items.push({ key: 'nav_back', label: '后退', icon: 'arrow_back', disabled: !navCanGoBack })
                    items.push({ key: 'nav_forward', label: '前进', icon: 'arrow_forward', disabled: !navCanGoForward })
                    items.push({ key: 'nav_reload', label: '重新加载', icon: 'refresh', shortcut: `${cmdOrCtrl}R` })
                }

                if (params.linkURL) {
                    sep()
                    items.push({ key: 'open_link_new_tab', label: '在新标签页中打开链接', icon: 'open_in_new' })
                    items.push({ key: 'open_link_external', label: '在系统浏览器中打开链接', icon: 'public' })
                    items.push({ key: 'copy_link', label: '复制链接地址', icon: 'link' })
                }

                if (params.mediaType === 'image' || params.hasImageContents) {
                    sep()
                    if (params.srcURL && /^https?:\/\//i.test(params.srcURL)) {
                        items.push({ key: 'open_image_new_tab', label: '在新标签页中打开图片', icon: 'open_in_new' })
                    }
                    items.push({ key: 'copy_image', label: '复制图片', icon: 'image' })
                    if (params.srcURL) {
                        items.push({ key: 'copy_image_address', label: '复制图片地址', icon: 'link' })
                        items.push({ key: 'save_image', label: '图片另存为...', icon: 'download' })
                    }
                }

                if (selectedText) {
                    sep()
                    items.push({ key: 'copy', label: '复制', icon: 'content_copy', shortcut: `${cmdOrCtrl}C` })
                    const truncLabel = selectedText.length > 12 ? `${selectedText.slice(0, 12)}…` : selectedText
                    // 搜索引擎文案由渲染层 CustomContextMenu 按当前引擎改写（主进程不持有偏好）
                    items.push({ key: 'search_selection', label: `搜索“${truncLabel}”`, icon: 'search' })
                    sep()
                    items.push({ key: 'annotate', label: '标注', icon: 'annotation' })
                    items.push({ key: 'excerpt', label: '摘录为文档', icon: 'note_add' })
                    const canMindmap = params.pageURL.startsWith('https://') && (!params.frame || params.frame === wc.mainFrame)
                    let mindmapAvailable = false
                    if (canMindmap && noteManagerInstance) {
                        try {
                            mindmapAvailable = await noteManagerInstance.hasMindmapForConversationUrl(params.pageURL)
                        } catch {
                            mindmapAvailable = false
                        }
                        if (owner.isDestroyed() || wc.isDestroyed()) return
                    }
                    if (mindmapAvailable) {
                        items.push({ key: 'mindmap', label: '加入当前导图', icon: 'diagram_flow_horizontal' })
                    }
                    items.push({ key: 'sidebar_ask', label: '在侧边栏中提问', icon: 'chat' })
                } else if (!params.linkURL && !(params.mediaType === 'image' || params.hasImageContents) && /^https?:\/\//i.test(params.pageURL)) {
                    // 空白处剪藏组：整页动作只在无链接/图片/选区上下文时出现（既有门控语义保留）
                    sep()
                    items.push({ key: 'clip_send', label: '发送到 AI/Agent', icon: 'send' })
                    items.push({ key: 'clip_save_note', label: '保存网页为笔记', icon: 'note_add' })
                }
            }

            sep()
            items.push(inspectItem)
            // 连续分隔符/首尾分隔符清理（合并组之间已按需插入）
            const cleaned: ContextMenuEntry[] = []
            for (const entry of items) {
                if ('type' in entry && entry.type === 'separator') {
                    const prev = cleaned[cleaned.length - 1]
                    if (!prev || 'type' in prev) continue
                }
                cleaned.push(entry)
            }
            while (cleaned.length && 'type' in cleaned[cleaned.length - 1]) cleaned.pop()

            pendingContextMenus.set(wc.id, { wc, owner, params, selectedText })
            const cursorPos = screen.getCursorScreenPoint()
            const contentBounds = owner.getContentBounds()
            const x = Math.max(0, Math.round(cursorPos.x - contentBounds.x))
            const y = Math.max(0, Math.round(cursorPos.y - contentBounds.y))
            owner.webContents.send('webview:show-contextmenu', {
                x,
                y,
                wcId: wc.id,
                items: cleaned,
                selectionText: selectedText || undefined,
                pageURL: params.pageURL || undefined,
                browserMenu: true
            })
            return
        }

        // 浏览器型面板（自由工作台 web 面板 / 文档工作台浏览器槽位与网页标签）：
        // 注入整页剪藏入口，动作由渲染层接管交互式流程（目标选择/工作区两级菜单）。
        // 剪藏作用域是整页而非划词，只在无选区时注入——划词态菜单语义属于选区
        // （标注/摘录/导图/提问），混入整页入口会让"保存网页为笔记"表现得像划词动作；
        // 同时无选区时网页正文右键原本没有任何菜单项，这两条让空菜单变得可用。
        if (!selectedText && getWebviewKind(wc.id) === 'browser' && /^https?:\/\//i.test(params.pageURL)) {
            items.push({
                key: 'clip_send',
                label: '发送到 AI/Agent',
                icon: 'send'
            })
            items.push({
                key: 'clip_save_note',
                label: '保存网页为笔记',
                icon: 'note_add'
            })
        }

        if (params.selectionText || params.editFlags.canCopy) {
            items.push({
                key: 'copy',
                label: '复制',
                icon: 'content_copy',
                shortcut: `${cmdOrCtrl}C`,
                disabled: !params.editFlags.canCopy && !selectedText
            })
        }
        if (canCaptureNote) {
            if (hasMindmap) {
                items.push({
                    key: 'mindmap',
                    label: '加入当前导图',
                    icon: 'diagram_flow_horizontal'
                })
            }
            items.push({
                key: 'annotate',
                label: '标注',
                icon: 'annotation'
            })
            items.push({
                key: 'excerpt',
                label: '摘录为文档',
                icon: 'note_add'
            })
        }
        if (owner === quickWindow && quickPrimaryWebviews.has(wc.id) && selectedText) {
            items.push({
                key: 'sidebar_ask',
                label: '在侧边栏中提问',
                icon: 'chat'
            })
        } else if (owner === mainWindow && selectedText) {
            items.push({
                key: 'sidebar_ask',
                label: '在侧边栏中提问',
                icon: 'chat'
            })
        }
        if (params.isEditable) {
            if (items.length) items.push({ type: 'separator' })
            items.push({
                key: 'cut',
                label: '剪切',
                icon: 'content_cut',
                shortcut: `${cmdOrCtrl}X`,
                disabled: !params.editFlags.canCut
            })
            items.push({
                key: 'paste',
                label: '粘贴',
                icon: 'content_paste',
                shortcut: `${cmdOrCtrl}V`,
                disabled: !params.editFlags.canPaste
            })
            items.push({
                key: 'select_all',
                label: '全选',
                icon: 'select_all',
                shortcut: `${cmdOrCtrl}A`
            })
        }
        if (params.linkURL) {
            if (items.length) items.push({ type: 'separator' })
            items.push({
                key: 'copy_link',
                label: '复制链接',
                icon: 'link'
            })
        }
        if (params.mediaType === 'image' || params.hasImageContents) {
            if (items.length) items.push({ type: 'separator' })
            items.push({
                key: 'copy_image',
                label: '复制图片',
                icon: 'image'
            })
            if (params.srcURL) {
                items.push({
                    key: 'save_image',
                    label: '图片另存为...',
                    icon: 'download'
                })
            }
        }

        if (!items.length) return

        pendingContextMenus.set(wc.id, {
            wc,
            owner,
            params,
            selectedText
        })

        const cursor = screen.getCursorScreenPoint()
        const bounds = owner.getContentBounds()
        const x = Math.max(0, Math.round(cursor.x - bounds.x))
        const y = Math.max(0, Math.round(cursor.y - bounds.y))

        owner.webContents.send('webview:show-contextmenu', {
            x,
            y,
            wcId: wc.id,
            items,
            selectionText: selectedText || undefined,
            pageURL: params.pageURL || undefined
        })
    })

    wc.once('destroyed', () => {
        pendingContextMenus.delete(wc.id)
    })
}

export async function handleWebviewContextMenuAction(
    wcId: number,
    actionKey: string,
    data?: unknown
): Promise<{ success: boolean; error?: string }> {
    const cached = pendingContextMenus.get(wcId)
    if (!cached) {
        return { success: false, error: '右键菜单上下文已失效' }
    }
    const { wc, owner, params, selectedText } = cached
    if (wc.isDestroyed() || owner.isDestroyed()) {
        pendingContextMenus.delete(wcId)
        return { success: false, error: '目标窗口已销毁' }
    }
    // 自由工作台伴读路由：菜单动作可传目标 paneId，主进程只做形态校验并
    // 透传；缺省或非法值保持旧单槽路由。
    const targetPaneId =
        data && typeof data === 'object' && typeof (data as { targetPaneId?: unknown }).targetPaneId === 'string'
            ? ((data as { targetPaneId: string }).targetPaneId.trim() || undefined)
            : undefined

    try {
        switch (actionKey) {
            case 'copy': {
                if (selectedText) {
                    await writeClipboardText(selectedText)
                }
                wc.copy()
                break
            }
            case 'cut': {
                wc.focus()
                wc.cut()
                break
            }
            case 'paste': {
                if (!owner.isDestroyed()) owner.focus()
                wc.focus()
                const modifier = process.platform === 'darwin' ? 'command' : 'control'
                wc.sendInputEvent({ type: 'keyDown', keyCode: 'V', modifiers: [modifier] })
                wc.sendInputEvent({ type: 'keyUp', keyCode: 'V', modifiers: [modifier] })
                break
            }
            case 'select_all': {
                wc.focus()
                wc.selectAll()
                break
            }
            case 'copy_link': {
                if (params.linkURL) {
                    await writeClipboardText(params.linkURL)
                }
                break
            }
            case 'copy_image': {
                wc.copyImageAt(params.x, params.y)
                break
            }
            case 'save_image': {
                if (params.srcURL) {
                    await saveWebviewImage(wc, owner, params.srcURL)
                }
                break
            }
            case 'nav_back':
            case 'nav_forward':
            case 'nav_reload': {
                // 导航类与快捷键共用同一条执行链（webview:browser-command），
                // 渲染层按 wcId 映射到标签句柄并标注「用户导航」——
                // 历史记录行为与地址栏按钮保持一致（P0-3 设计契约）。
                if (!owner.isDestroyed()) {
                    const command =
                        actionKey === 'nav_back'
                            ? { type: 'back' as const }
                            : actionKey === 'nav_forward'
                              ? { type: 'forward' as const }
                              : { type: 'reload' as const, ignoreCache: false }
                    owner.webContents.send('webview:browser-command', { wcId, command })
                }
                break
            }
            case 'open_link_new_tab':
            case 'open_image_new_tab': {
                // 后台新开标签（Chrome 右键语义）：经渲染层 open-link-internal 通道，
                // 插入位置/激活规则与 Ctrl+点击一致由面板层统一处理。
                const targetUrl = actionKey === 'open_link_new_tab' ? params.linkURL : params.srcURL
                if (targetUrl && /^https?:\/\//i.test(targetUrl) && !owner.isDestroyed()) {
                    owner.webContents.send('webview:open-link-internal', {
                        wcId,
                        url: targetUrl,
                        newTab: true,
                        background: true,
                        source: 'user' as const
                    })
                }
                break
            }
            case 'open_url_new_tab': {
                // 前台新标签打开任意 http(s) URL（搜索选中文字等渲染层改写动作的落点）。
                // data 契约：{ url }——非 http(s) 一律拒绝，防渲染层漏洞放大。
                const payloadUrl =
                    data && typeof data === 'object' && typeof (data as { url?: unknown }).url === 'string'
                        ? (data as { url: string }).url
                        : ''
                if (!payloadUrl || !/^https?:\/\//i.test(payloadUrl)) {
                    return { success: false, error: 'open_url_new_tab 仅支持 http(s) 链接' }
                }
                if (!owner.isDestroyed()) {
                    owner.webContents.send('webview:open-link-internal', {
                        wcId,
                        url: payloadUrl,
                        newTab: true,
                        background: false,
                        source: 'user' as const
                    })
                }
                break
            }
            case 'open_link_external': {
                if (params.linkURL) {
                    openBrowserWindowInternal(params.linkURL)
                }
                break
            }
            case 'copy_image_address': {
                if (params.srcURL) {
                    await writeClipboardText(params.srcURL)
                }
                break
            }
            case 'search_selection': {
                // 实际搜索动作由渲染层 CustomContextMenu 改写（按当前搜索引擎拼 URL 后
                // 回调 open_url_new_tab）；主进程收到的 search_selection 直接命中
                // 说明渲染层未改写（异常路径），此时按空操作成功返回，不做任何导航。
                break
            }
            case 'inspect': {
                try {
                    wc.inspectElement(params.x, params.y)
                    if (!wc.isDevToolsOpened()) wc.openDevTools({ mode: 'detach' })
                } catch (err) {
                    console.warn('[ContextMenu] 检查元素失败:', err)
                }
                break
            }
            case 'mindmap': {
                if (selectedText && params.pageURL) {
                    owner.webContents.send('mindmaps:selection', {
                        text: selectedText,
                        url: params.pageURL,
                        title: wc.getTitle(),
                        webContentsId: wc.id,
                        ...(targetPaneId ? { targetPaneId } : {})
                    })
                }
                break
            }
            case 'annotate':
            case 'excerpt': {
                if (selectedText) {
                    executeNoteCapture(wc, owner, params, selectedText, actionKey, targetPaneId)
                }
                break
            }
            case 'sidebar_ask': {
                if (selectedText) {
                    showAndFocusWindow(owner)
                    if (owner === quickWindow) {
                        owner.webContents.send('quick:ask-sidebar', { text: selectedText, wcId: wc.id, ...(targetPaneId ? { targetPaneId } : {}) })
                    } else {
                        owner.webContents.send('main:ask-sidebar', { text: selectedText, wcId: wc.id, ...(targetPaneId ? { targetPaneId } : {}) })
                    }
                }
                break
            }
            default:
                return { success: false, error: `未知菜单动作: ${actionKey}` }
        }
        return { success: true }
    } catch (error) {
        console.error('[ContextMenu] 执行动作失败:', actionKey, error)
        return { success: false, error: String(error) }
    }
}

async function saveWebviewImage(wc: Electron.WebContents, owner: BrowserWindow, url: string): Promise<void> {
    let name = 'image.png'
    try {
        const candidate = decodeURIComponent(basename(new URL(url).pathname))
        if (candidate) name = candidate
    } catch { /* data URL 等没有文件名 */ }
    const result = await dialog.showSaveDialog(owner, { title: '图片另存为', defaultPath: name })
    if (result.canceled || !result.filePath || wc.isDestroyed()) return

    if (url.startsWith('data:')) {
        const match = /^data:image\/[^;,]+;base64,(.*)$/s.exec(url)
        if (!match) throw new Error('不支持的图片数据格式')
        await writeFile(result.filePath, Buffer.from(match[1], 'base64'))
        return
    }

    const sharedSession = wc.session
    // 监听器挂在共享 session 上，必须保证所有出口都摘除——
    // 目标下载永不触发（链接失效/会话被覆盖/webContents 先销毁）时，
    // 无兜底的监听器会永久残留并闭包持有 wc 引用。
    const onDownload = (_event: Electron.Event, item: Electron.DownloadItem, source: Electron.WebContents): void => {
        if (source?.id !== wc.id || item.getURL() !== url) return
        cleanup()
        item.setSavePath(result.filePath!)
    }
    const cleanup = (): void => {
        sharedSession.removeListener('will-download', onDownload)
        clearTimeout(downloadWatchdog)
        wc.removeListener('destroyed', cleanup)
    }
    // 下载通常数秒内发起；超时仍未命中视为流程中断，摘除监听
    const downloadWatchdog = setTimeout(cleanup, 15_000)
    wc.once('destroyed', cleanup)
    // prependListener 保证先于 BrowserDownloadService 设置保存路径，使后者读到 getSavePath() 非空后跳过
    sharedSession.prependListener('will-download', onDownload)
    try {
        wc.downloadURL(url)
    } catch (error) {
        cleanup()
        throw error
    }
}

let toolbarWindow: BrowserWindow | null = null
export function getToolbarWindow(): BrowserWindow | null { return toolbarWindow }

// 最近一次触发工具条的选中文本缓存。按钮点击时由 toolbar:trigger-action 读取，
// 全程不发 Ctrl+C。hideToolbarWindow 时清空（避免残留旧选区被后续动作误用）。
let cachedSelectionText = ''
export function setCachedSelectionText(text: string): void { cachedSelectionText = text }
export function getCachedSelectionText(): string { return cachedSelectionText }

export function destroyToolbarWindow(): void {
    const windowToDestroy = toolbarWindow
    toolbarWindow = null
    cachedSelectionText = ''
    if (!windowToDestroy || windowToDestroy.isDestroyed()) return
    try {
        windowToDestroy.destroy()
    } catch (error) {
        console.warn(`[Toolbar] Failed to destroy toolbar window: ${String(error)}`)
    }
}

export function createToolbarWindow(): void {
    if (toolbarWindow && !toolbarWindow.isDestroyed()) return
    toolbarWindow = null

    const createdToolbarWindow = new BrowserWindow({
        width: 360,
        height: 40,
        frame: false,
        transparent: true,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        // 通过 showInactive() 控制弹出时不夺焦；窗口本身必须可聚焦，
        // 否则 Windows 下首次 hide/show 后可能无法再次完成鼠标点击序列。
        focusable: true,
        show: false,
        backgroundColor: '#00000000',
        icon: getWindowIcon(),
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            sandbox: false,
            contextIsolation: true,
            nodeIntegration: false,
            backgroundThrottling: false
        }
    })
    toolbarWindow = createdToolbarWindow

    createdToolbarWindow.on('closed', () => {
        if (toolbarWindow === createdToolbarWindow) toolbarWindow = null
    })

    const discardBrokenToolbarWindow = (reason: string): void => {
        if (toolbarWindow !== createdToolbarWindow) return
        console.warn(`[Toolbar] Renderer unavailable (${reason}); recreating on next trigger`)
        toolbarWindow = null
        if (!createdToolbarWindow.isDestroyed()) createdToolbarWindow.destroy()
    }

    createdToolbarWindow.webContents.on('render-process-gone', () => {
        discardBrokenToolbarWindow('render-process-gone')
    })
    createdToolbarWindow.webContents.on('unresponsive', () => {
        discardBrokenToolbarWindow('unresponsive')
    })
    createdToolbarWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
        if (isMainFrame) discardBrokenToolbarWindow(`${errorCode}: ${errorDescription}`)
    })

    const hash = 'toolbar'
    if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
        void createdToolbarWindow.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/#${hash}`).catch((error: unknown) => {
            discardBrokenToolbarWindow(`loadURL: ${String(error)}`)
        })
    } else {
        void createdToolbarWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash }).catch((error: unknown) => {
            discardBrokenToolbarWindow(`loadFile: ${String(error)}`)
        })
    }
}

export function showToolbarAt(physX: number, physY: number): void {
    if (!toolbarWindow || toolbarWindow.isDestroyed() || toolbarWindow.webContents.isDestroyed()) {
        toolbarWindow = null
        createToolbarWindow()
    }
    if (!toolbarWindow) return

    // 定位与边界适配统一使用 Electron screen 逻辑坐标系，消除高DPI错位风险
    const display = screen.getDisplayNearestPoint({ x: physX, y: physY })
    const scale = display.scaleFactor || 1

    const logicalX = physX / scale
    const logicalY = physY / scale

    const width = 360
    const height = 40

    let targetX = logicalX - width / 2
    let targetY = logicalY - height - 12 // 在鼠标上方 12 逻辑像素弹出

    const { x, y, width: dispW } = display.bounds
    if (targetY < y) {
        targetY = logicalY + 20 // 顶部溢出时翻转到下方
    }
    targetX = Math.max(x, Math.min(targetX, x + dispW - width))

    try {
        toolbarWindow.setBounds({
            x: Math.round(targetX),
            y: Math.round(targetY),
            width,
            height
        })

        toolbarWindow.showInactive() // ⚠️ 必须 showInactive()，不夺焦
    } catch (error) {
        console.warn(`[Toolbar] Failed to show toolbar window; recreating: ${String(error)}`)
        destroyToolbarWindow()
    }
}

export function hideToolbarWindow(): void {
    if (toolbarWindow && toolbarWindow.isVisible()) {
        toolbarWindow.hide()
    }
    cachedSelectionText = ''
}

export function isPointInToolbar(physX: number, physY: number): boolean {
    if (!toolbarWindow || !toolbarWindow.isVisible()) return false
    const bounds = toolbarWindow.getBounds()
    const display = screen.getDisplayNearestPoint({ x: physX, y: physY })
    const scale = display.scaleFactor || 1

    const left = bounds.x * scale - 10
    const right = (bounds.x + bounds.width) * scale + 10
    const top = bounds.y * scale - 10
    const bottom = (bounds.y + bounds.height) * scale + 10

    return physX >= left && physX <= right && physY >= top && physY <= bottom
}

