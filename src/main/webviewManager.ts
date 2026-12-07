/**
 * Webview 和窗口管理模块
 * 负责主窗口创建、Webview 注入脚本、上下文菜单以及新窗口管理
 */

import { app, screen, session, BrowserWindow, shell, nativeImage, Tray, Menu, clipboard, dialog, webContents, ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import { join, basename } from 'path'
import { accessSync } from 'fs'
import { writeFile } from 'fs/promises'
import { is } from '@electron-toolkit/utils'
import type Store from 'electron-store'
import { startSummaryPromptsWatcher } from './summaryPrompts'
import { generateNoteCaptureScript } from '../shared/utils/webviewScripts'
import type { NoteDraft } from '../shared/types/notes'
import type { AnnotationCaptureRequest } from '../shared/types/annotations'
import type { ContextMenuEntry } from '../shared/types/contextMenu'
import { WORKBENCH_FILE_SCHEME } from './services/workbenchService'
import { authStateService } from './services/AuthStateService'
import { hasGoogleLoginCookie, initGoogleAuthCookieTracker, isGoogleCookieDomain, isGoogleSignedInCached, reloadMatchingWebviews, unwrapSigninRedirectUrl } from './services/sessionCookieService'
import { detectSystemBrowser, externalBrowserAuthService, isThirdPartyGoogleOAuthUrl } from './services/externalBrowserAuthService'
import { getBrowserUseService } from './services/browserUse'
import { platformAuthStorage } from '../shared/config/selectors'
import type { NoteManager } from './noteManager'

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

// 主窗口最小宽度基线：工作台三栏（文件树260 + 编辑器~460 + AI侧边栏300）+ 分割条 ≈ 1100。
const MAIN_MIN_WIDTH_SINGLE = 1100
// 副侧边栏展开时（主/副双栏 redesign）右侧构成：主栏固定 360 + 副栏内容最小 360 + dock 36 = 756；
// 叠加左栏最小 260 + 编辑器保底 380 + 分割条约 10，下限 = 260+380+756+10 = 1406。
// 副栏折叠（dock-only）/清单为空时恢复单栏宽度规则（本开关换绑对象即「副栏展开」）。
const MAIN_MIN_WIDTH_DUAL_AI = 1406
let mainWindow: BrowserWindow | null = null
let quickWindow: BrowserWindow | null = null
export function getQuickWindow(): BrowserWindow | null { return quickWindow }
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

/**
 * 主窗口最小宽度随工作台双 AI 侧栏状态切换：双栏并排时抬高到下限，
 * 低于新下限的现有窗口顺带回宽并钳在屏幕工作区内；恢复单栏时回到默认最小宽度。
 */
export function setMainWindowDualAiMinWidth(enabled: boolean): void {
    const win = mainWindow
    if (!win || win.isDestroyed()) return
    const bounds = win.getBounds()
    const area = screen.getDisplayMatching(bounds).workArea
    const minWidth = enabled ? Math.min(MAIN_MIN_WIDTH_DUAL_AI, area.width) : MAIN_MIN_WIDTH_SINGLE
    const [, minHeight] = win.getMinimumSize()
    win.setMinimumSize(minWidth, minHeight)
    if (!enabled) return
    if (win.isMaximized()) return
    if (bounds.width >= minWidth) return
    const width = minWidth
    const x = Math.min(Math.max(bounds.x, area.x), Math.max(area.x, area.x + area.width - width))
    win.setBounds({ ...bounds, x, width })
}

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

function isInteractiveGoogleSignInUrl(value: string): boolean {
    const url = parseHttpUrl(value)
    if (!url || url.hostname.toLowerCase() !== 'accounts.google.com') return false
    if (url.searchParams.get('passive') === 'true') return false
    const lowerPath = url.pathname.toLowerCase()
    if (
        lowerPath.startsWith('/checkcookie') ||
        lowerPath.startsWith('/rotatecookies') ||
        lowerPath.startsWith('/listaccounts') ||
        lowerPath.startsWith('/logout') ||
        lowerPath.startsWith('/signout')
    ) {
        return false
    }
    return (
        lowerPath.startsWith('/v3/signin') ||
        lowerPath.startsWith('/servicelogin') ||
        lowerPath.startsWith('/accountchooser') ||
        lowerPath.startsWith('/addsession') ||
        lowerPath.startsWith('/interactivelogin') ||
        lowerPath.startsWith('/o/oauth2') ||
        lowerPath.startsWith('/signin')
    )
}

function isGoogleAddSessionUrl(value: string): boolean {
    const url = parseHttpUrl(value)
    if (!url || url.hostname.toLowerCase() !== 'accounts.google.com') return false
    return url.pathname.toLowerCase().startsWith('/addsession')
}

function isGoogleHardRejectedUrl(value: string): boolean {
    const url = parseHttpUrl(value)
    if (!url || url.hostname.toLowerCase() !== 'accounts.google.com') return false
    const lowerPath = url.pathname.toLowerCase()
    return lowerPath.includes('/rejected') || lowerPath.includes('/deniedsigninrejected')
}

function isGoogleNeedsExternalFallbackUrl(value: string): boolean {
    const url = parseHttpUrl(value)
    if (!url || url.hostname.toLowerCase() !== 'accounts.google.com') return false
    const lowerPath = url.pathname.toLowerCase()
    return (
        lowerPath.startsWith('/v3/signin/identifier') ||
        lowerPath.startsWith('/v3/signin/pwd') ||
        lowerPath.startsWith('/v3/signin/rejected') ||
        lowerPath.startsWith('/deniedsigninrejected')
    )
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

export function getWebviewClickInterceptorScript(): string {
    return `
    (function() {
      try {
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
        window.addEventListener('click', onUserGesture, true);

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

interface StandardUserAgent {
    userAgent: string
    chromeMajor: string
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
    const chromeMajor = raw.match(/Chrome\/(\d+)/)?.[1] ?? ''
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
        platform
    }
}

let sharedSessionHardened = false

/**
 * 为共享 Session 伪装浏览器特征，使 webview 内的站点无法据 UA 或 Client Hints
 * 判定当前为非标准浏览器环境。幂等：多次调用只生效一次。
 */
export function setupSharedSessionUserAgent(): void {
    initGoogleAuthCookieTracker()
    const sharedSession = session.fromPartition(SHARED_PARTITION)
    const { userAgent, chromeMajor, platform } = buildStandardChromeUserAgent()
    sharedSession.setUserAgent(userAgent)
    if (chromeMajor) {
        // 同步全局回退 UA，防止未绑定 persist:shared 的请求回落到含 Electron/ 的默认 UA。
        app.userAgentFallback = userAgent
    }

    if (sharedSessionHardened || !chromeMajor) return
    sharedSessionHardened = true

    // Electron 的主文档导航请求完全不发 Client Hints，子资源请求则会发；真实 Chrome 两者都发，
    // 缺失首屏低熵提示本身就是明显特征。这里仅在 mainFrame/subFrame 缺失对应请求头时补齐，
    // 不覆盖 Chromium 已自行生成的子资源/高熵 Client Hints。
    // 品牌列表刻意与 navigator.userAgentData.brands 保持一致（不含 Google Chrome），
    // 避免请求头与页面 JS 给出互相矛盾的品牌信息。Client Hints 仅 HTTPS 发送，故不改写 http。
    // 品牌值在此硬编码而非运行时读取：读取 brands 需要额外建窗加载页面（异步、约 200ms），
    // 而当前硬编码值与 Electron 42 内置 Chromium 实际发送值一致。升级 Electron 大版本后
    // 若 Chromium 轮换 GREASE 品牌，需同步更新此处。
    const clientHints: Record<string, string> = {
        'sec-ch-ua': `"Not/A)Brand";v="99", "Chromium";v="${chromeMajor}"`,
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': `"${platform}"`
    }
    sharedSession.webRequest.onBeforeSendHeaders({ urls: ['https://*/*'] }, (details, callback) => {
        const requestHeaders = details.requestHeaders || {}
        if (details.resourceType !== 'mainFrame' && details.resourceType !== 'subFrame') {
            callback({ requestHeaders })
            return
        }
        const existingLower = new Set(Object.keys(requestHeaders).map((key) => key.toLowerCase()))
        for (const [key, value] of Object.entries(clientHints)) {
            if (!existingLower.has(key)) {
                requestHeaders[key] = value
            }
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

    // 不注册任何脚本注入处理器，确保 Google 登录页保持零注入的纯净上下文
    win.webContents.setWindowOpenHandler((d) => {
        if (d.url === 'about:blank' || isGoogleAuthUrl(d.url, true)) {
            return { action: 'allow', overrideBrowserWindowOptions: createGoogleAuthWindowOptions() }
        }
        openBrowserWindowInternal(d.url)
        return { action: 'deny' }
    })

    let completed = false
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

    win.webContents.on('did-navigate', (_event, url) => {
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
        // 工作台三栏（文件树260 + 编辑器~460 + AI侧边栏300）+ 分割条 ≈ 1100，
        // 低于该宽度时编辑器被挤压成竖排单字，不可读；
        // 双 AI 侧栏并排时由 setMainWindowDualAiMinWidth 动态抬高该下限。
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
                  // Windows 使用 renderer 自绘三键，最大化由 setBounds(workArea)
                  // 完成，避免原生 titleBarOverlay 最大化时的瞬时黑帧。
                  // 此处不能设置 titleBarStyle: hidden，否则顶部会被非客户区
                  // 命中接管，renderer 收不到手动拖动所需的 pointerdown。
                }
              : {
                titleBarStyle: 'hidden' as const,
                titleBarOverlay: {
                    color: '#EBF4FF',
                    symbolColor: '#333333',
                    height: 38
                }
            }),
        backgroundColor: '#EBF4FF',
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
        if (webContents.getType() === 'webview' && isGoogleAddSessionUrl(url)) {
            e.preventDefault()
            console.log('[Main] Intercepting Google AddSession, launching external browser, wcId:', webContents.id)
            void externalBrowserAuthService.start({
                targetUrl: url,
                targetWcId: webContents.id,
                fallbackReturnUrl: resolveFallbackReturnUrl(webContents),
                addAccount: true
            })
            return
        }
        if (webContents.getType() === 'webview' && isInteractiveGoogleSignInUrl(url)) {
            const currentUrl = webContents.getURL()
            const isThirdPartyOAuth = isThirdPartyGoogleOAuthUrl(url, currentUrl)
            const needsExternalFallback = isGoogleNeedsExternalFallbackUrl(url)
            const hardRejected = isGoogleHardRejectedUrl(url)

            if (isThirdPartyOAuth && isGoogleSignedInCached() && !needsExternalFallback) {
                // 第三方 OAuth 且应用内已登录 Google：不拦截，直接复用已有 Google 会话
            } else if (externalBrowserAuthService.canAutoTrigger(webContents.id) || hardRejected) {
                e.preventDefault()
                console.log('[Main] Intercepting Google interactive sign-in, launching external browser, wcId:', webContents.id)
                const currentIsGoogleProduct = isGoogleCookieDomain(parseHttpUrl(currentUrl)?.hostname ?? '')
                void externalBrowserAuthService.start({
                    targetUrl: url,
                    targetWcId: webContents.id,
                    fallbackReturnUrl: resolveFallbackReturnUrl(webContents),
                    ...(isThirdPartyOAuth && !needsExternalFallback ? { resumeOAuthUrl: url } : {}),
                    ...(!isThirdPartyOAuth && currentIsGoogleProduct && isGoogleSignedInCached() ? { addAccount: true } : {})
                })
                return
            }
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
            const fallbackReturnUrl = resolveFallbackReturnUrl(webContents)
            const isThirdPartyOAuth = isThirdPartyGoogleOAuthUrl(url, fallbackReturnUrl)
            const hardRejected = isGoogleHardRejectedUrl(url)
            const needsExternalFallback = isGoogleNeedsExternalFallbackUrl(url)
            const currentAuthStatus = externalBrowserAuthService.getStatus()
            const authBusy = currentAuthStatus.phase === 'waiting_browser' || currentAuthStatus.phase === 'extracting'

            if (isThirdPartyOAuth && isGoogleSignedInCached() && !needsExternalFallback) {
                // 第三方 OAuth 在已登录 Google 时直连，不拉起外部浏览器
            } else if (
                (!authBusy && hardRejected && detectSystemBrowser() !== null) ||
                (needsExternalFallback && externalBrowserAuthService.canAutoTrigger(webContents.id)) ||
                (!isThirdPartyOAuth && isInteractiveGoogleSignInUrl(url) && externalBrowserAuthService.canAutoTrigger(webContents.id))
            ) {
                console.log('[Main] Google interactive sign-in landed in webview, launching external browser, wcId:', webContents.id)
                const currentIsGoogleProduct = isGoogleCookieDomain(parseHttpUrl(fallbackReturnUrl ?? '')?.hostname ?? '')
                void externalBrowserAuthService.start({
                    targetUrl: url,
                    targetWcId: webContents.id,
                    fallbackReturnUrl,
                    ...(isGoogleAddSessionUrl(url) || (!isThirdPartyOAuth && currentIsGoogleProduct && isGoogleSignedInCached())
                        ? { addAccount: true }
                        : {})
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
            const result = await webContents.mainFrame.executeJavaScript(getWebviewClickInterceptorScript(), true)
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

            // 登录/认证 URL：第三方 OAuth 在已登录 Google 时直接在应用内窗口复用登录态；
            // Google 自有产品或未登录场景下优先拉起独立系统浏览器登录并自动同步 Cookie
            if (isGoogleAuthUrl(url, true)) {
                const isThirdPartyOAuth = isThirdPartyGoogleOAuthUrl(url, webContents.getURL())
                if (isThirdPartyOAuth && !isGoogleAddSessionUrl(url) && isGoogleSignedInCached()) {
                    console.log('[Main] Reusing signed-in Google account in clean auth window:', logUrlHost(url))
                    openCleanGoogleAuthWindow(url, webContents)
                } else if (detectSystemBrowser() !== null) {
                    if (webContents.getType() === 'webview') {
                        console.log('[Main] Auth URL detected, launching external browser auth:', logUrlHost(url))
                        void externalBrowserAuthService.start({
                            targetUrl: url,
                            targetWcId: webContents.id,
                            fallbackReturnUrl: resolveFallbackReturnUrl(webContents),
                            addAccount: isGoogleAddSessionUrl(url) || (!isThirdPartyOAuth && isGoogleSignedInCached())
                        })
                    }
                } else {
                    console.log('[Main] Auth URL detected, opening clean Google auth window:', logUrlHost(url))
                    openCleanGoogleAuthWindow(url, webContents)
                }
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
    })

    webContents.on('did-create-window', (childWindow, details) => {
        console.log('[Main] webview did-create-window:', logUrlHost(details?.url || ''))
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
                (isGoogleHardRejectedUrl(url) || isGoogleAddSessionUrl(url) || isGoogleNeedsExternalFallbackUrl(url))
            ) {
                completed = true
                if (!childWindow.isDestroyed()) {
                    childWindow.close()
                }
                if (webContents.getType() === 'webview') {
                    void externalBrowserAuthService.start({
                        targetWcId: webContents.id,
                        fallbackReturnUrl: resolveFallbackReturnUrl(webContents),
                        addAccount: isGoogleAddSessionUrl(url)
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
                if (detectSystemBrowser() !== null) {
                    if (webContents.getType() === 'webview') {
                        console.log('[Main] Launching external browser for Google about:blank auth')
                        void externalBrowserAuthService.start({
                            targetWcId: webContents.id,
                            fallbackReturnUrl: resolveFallbackReturnUrl(webContents),
                            addAccount: true
                        })
                    }
                    return { action: 'deny' }
                }
                console.log('[Main] Allowing clean popup window for Google about:blank auth')
                return { action: 'allow', overrideBrowserWindowOptions: createGoogleAuthWindowOptions() }
            }
            return { action: 'deny' }
        }

        if (isGoogleAuthUrl(details.url, true)) {
            const isThirdPartyOAuth = isThirdPartyGoogleOAuthUrl(details.url, webContents.getURL())
            if (isThirdPartyOAuth && !isGoogleAddSessionUrl(details.url)) {
                if (isGoogleSignedInCached()) {
                    console.log('[Main] Reusing signed-in Google account in OAuth popup:', logUrlHost(details.url))
                    return { action: 'allow', overrideBrowserWindowOptions: createGoogleAuthWindowOptions() }
                }
                if (detectSystemBrowser() !== null) {
                    if (webContents.getType() === 'webview') {
                        console.log('[Main] Google not signed in, launching external browser for third-party OAuth:', logUrlHost(details.url))
                        void externalBrowserAuthService.start({
                            targetUrl: details.url,
                            targetWcId: webContents.id,
                            fallbackReturnUrl: resolveFallbackReturnUrl(webContents)
                        })
                    }
                    return { action: 'deny' }
                }
            } else if (detectSystemBrowser() !== null) {
                if (webContents.getType() === 'webview') {
                    console.log('[Main] Launching external browser for Google Auth popup:', logUrlHost(details.url))
                    void externalBrowserAuthService.start({
                        targetUrl: details.url,
                        targetWcId: webContents.id,
                        fallbackReturnUrl: resolveFallbackReturnUrl(webContents),
                        addAccount: isGoogleAddSessionUrl(details.url) || isGoogleSignedInCached()
                    })
                }
                return { action: 'deny' }
            }
            console.log('[Main] Allowing clean popup window for Google Auth:', logUrlHost(details.url))
            return { action: 'allow', overrideBrowserWindowOptions: createGoogleAuthWindowOptions() }
        }

        // 浏览器型面板：window.open / target=_blank 弹窗转面板内新开标签（渲染层路由），
        // 与点击拦截器的 __OPEN_LINK__ 浏览器分支保持同一语义。
        if (getWebviewKind(webContents.id) === 'browser') {
            const owner = BrowserWindow.fromWebContents(webContents.hostWebContents ?? webContents) || mainWindow
            if (owner && !owner.isDestroyed()) {
                owner.webContents.send('webview:open-link-internal', {
                    wcId: webContents.id,
                    url: details.url,
                    newTab: true,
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
        backgroundColor: '#ffffff',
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

    const win = quickWindow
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
    quickWindow.on('closed', () => { quickWindow = null; quickSidebarExpanded = false; quickPrimaryWebviews.clear() })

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
        backgroundColor: '#ffffff',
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
        const canCaptureNote = Boolean(selectedText) && params.pageURL.startsWith('https://') && (!params.frame || params.frame === wc.mainFrame)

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

        // 浏览器型面板（自由工作台 web 面板 / 文档工作台浏览器槽位与网页标签）：
        // 注入整页剪藏入口，动作由渲染层接管交互式流程（目标选择/工作区两级菜单）。
        // 无选区时网页正文右键原本没有任何菜单项，这两条同时让空菜单变得可用。
        if (getWebviewKind(wc.id) === 'browser' && /^https?:\/\//i.test(params.pageURL)) {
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
                    clipboard.writeText(selectedText)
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
                    clipboard.writeText(params.linkURL)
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
    sharedSession.on('will-download', onDownload)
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
