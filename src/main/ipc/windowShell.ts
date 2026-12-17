// windowShell 域 IPC：窗口控制、系统对话框与文件信息、剪贴板、临时文件、
// 输入合成、contextmenu 动作、store 读写、总结提示词文件、图片另存。
import { ipcMain, dialog, BrowserWindow, shell, screen, webContents } from 'electron'
import {
    readClipboardHTML,
    readClipboardImage,
    readClipboardText,
    writeClipboardText
} from '../utils/clipboardCompat'
import { basename, extname, join, dirname, resolve } from 'path'
import { stat, writeFile, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import {
    listSummaryPrompts,
    bootstrapSummaryPrompts,
    writeSummaryPrompt,
    deleteSummaryPrompt,
    ensureSummaryPromptsDir,
    getSummaryPromptsDir,
    type SummaryPromptFileItem
} from '../summaryPrompts'
import { dispatchFileDrop } from '../services/AutomationService'
import { resolveWorkbenchFileRequest, WORKBENCH_FILE_SCHEME } from '../services/workbenchService'
import {
    generateGeminiCanvasFigureExtractScript
} from '../../shared/utils/webviewScripts'
import type {
    GeminiCanvasExtractedData,
    GeminiCanvasFigureFrame,
    GeminiCanvasMainFramePayload
} from '../../shared/types/geminiCanvas'
import type { IpcContext } from './context'

let openFileDialogInProgress = false

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    return new Promise<T>((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => rejectPromise(new Error(`${label} 超时（${ms}ms）`)), ms)
        promise.then(
            (value) => { clearTimeout(timer); resolvePromise(value) },
            (error) => { clearTimeout(timer); rejectPromise(error) }
        )
    })
}

export function registerWindowShellIpc(ctx: IpcContext): void {
    const { store, getMainWindow, appThemeService } = ctx

    ipcMain.handle('appearance:get-state', () => ({ success: true, data: appThemeService.getState() }))
    ipcMain.handle('appearance:set-theme', (_event, preference: unknown) => {
        try { return { success: true, data: appThemeService.setPreference(preference) } }
        catch (error) { return { success: false, error: error instanceof Error ? error.message : String(error) } }
    })
    ipcMain.handle('appearance:set-gradient-enabled', (_event, enabled: unknown) => {
        try { return { success: true, data: appThemeService.setGradientEnabled(enabled) } }
        catch (error) { return { success: false, error: error instanceof Error ? error.message : String(error) } }
    })

    // macOS 使用原生 traffic lights 与 app-region 拖动，不注册手动拖动 IPC；
    // Windows 主窗口同样已切换为原生 app-region 拖动（systemChromium 命中，
    // OS 可见原生 move，支持贴靠/拖拽最大化），此处 IPC 主要服务 Linux 主窗口
    // 与 #quick / #diagnostics 等辅助窗口。
    if (process.platform !== 'darwin') {
      let dragState: {
        windowId: number
        startMousePoint: Electron.Point
        startContentBounds: Electron.Rectangle
      } | null = null

      ipcMain.on('window-drag-start', (event) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win) return
        const cursorPoint = screen.getCursorScreenPoint()
        dragState = {
          windowId: win.id,
          startMousePoint: cursorPoint,
          startContentBounds: win.getContentBounds()
        }
      })

      ipcMain.on('window-drag-move', (event) => {
        if (!dragState) return
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win || win.id !== dragState.windowId) return

        const currentMousePoint = screen.getCursorScreenPoint()
        const deltaX = currentMousePoint.x - dragState.startMousePoint.x
        const deltaY = currentMousePoint.y - dragState.startMousePoint.y

        // 固定内容尺寸，避免 Windows 隐形边框在 setPosition 中被递归累加。
        win.setContentBounds({
          x: dragState.startContentBounds.x + deltaX,
          y: dragState.startContentBounds.y + deltaY,
          width: dragState.startContentBounds.width,
          height: dragState.startContentBounds.height
        })
      })

      ipcMain.on('window-drag-end', () => {
        dragState = null
      })
    }

    // 地址栏「在系统浏览器中打开」：仅放行 http/https，防协议注入。
    ipcMain.handle('shell:open-external', async (_event, args: { url?: unknown }) => {
        const raw = typeof args?.url === 'string' ? args.url.trim() : ''
        try {
            const parsed = new URL(raw)
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
                return { success: false, error: '仅支持 http/https 链接' }
            }
            await shell.openExternal(parsed.href)
            return { success: true }
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : '打开失败' }
        }
    })

    ipcMain.handle('perform-contextmenu-action', async (_event, args: { wcId: number, action: 'copy' | 'paste' | 'save-image', data?: { url?: string } }) => {
        try {
            const { webContents } = require('electron')
            const allWc = webContents.getAllWebContents()
            console.log('[ContextMenu] 查找 wcId:', args.wcId, '所有 webContents IDs:', allWc.map((w: Electron.WebContents) => w.id))

            const target = allWc.find((w: Electron.WebContents) => w.id === args.wcId)

            if (!target) {
                console.error('[ContextMenu] 未找到目标 webContents, wcId:', args.wcId)
                return { success: false, error: '未找到目标内容窗口' }
            }

            console.log('[ContextMenu] 找到目标 webContents, action:', args.action)

            if (args.action === 'copy') {
                target.focus()
                target.copy()
                console.log('[ContextMenu] 执行 copy 完成')
                return { success: true }
            }
            if (args.action === 'paste') {
                // 自绘菜单点击后，宿主 BrowserWindow 可能失去 WebView 的输入焦点。
                // Electron 要求 sendInputEvent 的宿主窗口处于焦点状态，因此先恢复宿主窗口，
                // 再向目标 WebView 发送平台对应的原生粘贴快捷键，避免直接改 DOM value。
                const focusedWindow = BrowserWindow.getFocusedWindow()
                if (focusedWindow && !focusedWindow.isDestroyed()) {
                    focusedWindow.focus()
                }
                target.focus()
                const modifier = process.platform === 'darwin' ? 'command' : 'control'
                target.sendInputEvent({
                    type: 'keyDown',
                    keyCode: 'V',
                    modifiers: [modifier]
                })
                target.sendInputEvent({
                    type: 'keyUp',
                    keyCode: 'V',
                    modifiers: [modifier]
                })
                console.log('[ContextMenu] 执行 paste 完成 (原生快捷键):', modifier === 'command' ? 'Command+V' : 'Ctrl+V')
                return { success: true, method: 'native-keyboard-paste' }
            }
            if (args.action === 'save-image') {
                const url = args.data?.url || ''
                let ext = 'png'
                let name = 'image.png'
                try {
                    const u = new URL(url)
                    const pathname = u.pathname
                    const base = basename(pathname) || ''
                    const idx = base.lastIndexOf('.')
                    ext = idx !== -1 ? base.slice(idx + 1) : ext
                    name = base || `image.${ext}`
                } catch {
                    // URL 解析失败时使用默认文件名
                }

                const result = await dialog.showSaveDialog({
                    title: '图片另存为',
                    defaultPath: name,
                    filters: [{ name: '图片', extensions: [ext, 'png', 'jpg', 'jpeg', 'gif', 'webp'] }]
                })
                if (result.canceled || !result.filePath) {
                    return { success: false, error: '用户取消' }
                }
                const savePath = result.filePath

                if (url.startsWith('data:')) {
                    const match = url.match(/^data:(.*?);base64,(.*)$/)
                    if (!match) return { success: false, error: '无效图片数据' }
                    const content = Buffer.from(match[2], 'base64')
                    const { writeFile } = await import('fs/promises')
                    await writeFile(savePath, content)
                    return { success: true, filePath: savePath }
                }

                const session = target.session
                let cleaned = false
                let timeoutTimer: ReturnType<typeof setTimeout> | null = null
                const cleanup = (): void => {
                    if (cleaned) return
                    cleaned = true
                    if (timeoutTimer) {
                        clearTimeout(timeoutTimer)
                        timeoutTimer = null
                    }
                    session.removeListener('will-download', once)
                    target.removeListener('destroyed', cleanup)
                }
                const once = (_ev: Electron.Event, item: Electron.DownloadItem): void => {
                    const itemUrl = item.getURL()
                    const chain = typeof item.getURLChain === 'function' ? item.getURLChain() : []
                    if (itemUrl === url || chain.includes(url)) {
                        item.setSavePath(savePath)
                        cleanup()
                    }
                }
                timeoutTimer = setTimeout(cleanup, 30_000)
                target.once('destroyed', cleanup)
                session.on('will-download', once)
                try {
                    target.downloadURL(url)
                } catch (err) {
                    cleanup()
                    throw err
                }
                return { success: true, filePath: savePath }
            }

            return { success: false, error: '未知操作' }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.on('window-minimize', () => {
        getMainWindow()?.minimize()
    })

    ipcMain.on('window-maximize', () => {
        const win = getMainWindow()
        if (!win) return
        if (win.isMaximized()) {
            win.unmaximize()
        } else {
            win.maximize()
        }
    })

    // Windows 贴靠布局（snap layouts）落位：渲染层浮层选择 zone 后按分数矩形
    // 换算为当前显示器 workArea 的绝对几何。重要约束：zoomed 状态下绝不能直接
    // setBounds——Windows 会按 zoom 语义重新解释这次尺寸变更，Chromium 合成器
    // 收到自相矛盾的 resize 序列，多 webview 的合成表面会出现持久黑屏。
    // 必须先 unmaximize 退出 zoomed，再写入目标几何。
    ipcMain.handle('window-apply-snap-zone', (_event, rect: { x?: unknown; y?: unknown; width?: unknown; height?: unknown }) => {
        if (process.platform !== 'win32') return { success: false, error: '仅 Windows 支持' }
        const win = getMainWindow()
        if (!win || win.isDestroyed()) return { success: false, error: '窗口不可用' }
        const fractions = [rect?.x, rect?.y, rect?.width, rect?.height]
        if (!fractions.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)) {
            return { success: false, error: '非法的贴靠参数' }
        }
        const fx = rect.x as number
        const fy = rect.y as number
        const fw = rect.width as number
        const fh = rect.height as number
        if (fw <= 0 || fh <= 0 || fx + fw > 1.001 || fy + fh > 1.001) {
            return { success: false, error: '非法的贴靠参数' }
        }
        const display = screen.getDisplayMatching(win.getBounds())
        const area = display.workArea
        if (win.isMaximized()) win.unmaximize()
        win.setBounds({
            x: Math.round(area.x + fx * area.width),
            y: Math.round(area.y + fy * area.height),
            width: Math.round(fw * area.width),
            height: Math.round(fh * area.height)
        })
        return { success: true }
    })

    ipcMain.on('window-close', (event) => {
        // 作用于 sender 窗口：主窗口与诊断窗口等所有无边框窗口共用此 IPC
        BrowserWindow.fromWebContents(event.sender)?.close()
    })

    // 作用于 sender 窗口的置顶切换（诊断窗口等独立窗口用）
    ipcMain.handle('window-set-always-on-top', (event, pinned: boolean) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win || win.isDestroyed()) return { success: false, error: '窗口已销毁' }
        win.setAlwaysOnTop(pinned)
        return { success: true, data: win.isAlwaysOnTop() }
    })

    ipcMain.handle('select-file', async (event) => {
        if (openFileDialogInProgress) return null
        openFileDialogInProgress = true
        const owner = BrowserWindow.fromWebContents(event.sender)
        try {
            if (owner && !owner.isDestroyed()) {
                owner.focus()
                if (process.platform === 'win32') owner.setEnabled(false)
            }
            const options: Electron.OpenDialogOptions = {
                properties: ['openFile']
            }
            const result = owner
                ? await dialog.showOpenDialog(owner, options)
                : await dialog.showOpenDialog(options)

            if (result.canceled) return null
            return result.filePaths[0]
        } finally {
            if (owner && !owner.isDestroyed()) {
                if (process.platform === 'win32') owner.setEnabled(true)
                owner.focus()
            }
            openFileDialogInProgress = false
        }
    })

    ipcMain.handle('get-file-info', async (_event, filePath: string) => {
        try {
            const info = await stat(filePath)
            const fileName = basename(filePath)
            const ext = extname(filePath).toLowerCase()

            const mimeTypes: Record<string, string> = {
                '.jpg': 'image/jpeg',
                '.jpeg': 'image/jpeg',
                '.png': 'image/png',
                '.gif': 'image/gif',
                '.webp': 'image/webp',
                '.pdf': 'application/pdf',
                '.txt': 'text/plain',
                '.md': 'text/markdown',
                '.markdown': 'text/markdown',
                '.json': 'application/json',
                '.jsonl': 'application/json',
                '.yml': 'text/yaml',
                '.yaml': 'text/yaml',
                '.toml': 'application/toml',
                '.ini': 'text/plain',
                '.conf': 'text/plain',
                '.cfg': 'text/plain',
                '.log': 'text/plain',
                '.xml': 'application/xml',
                '.html': 'text/html',
                '.htm': 'text/html',
                '.css': 'text/css',
                '.scss': 'text/x-scss',
                '.less': 'text/x-less',
                '.js': 'text/javascript',
                '.mjs': 'text/javascript',
                '.cjs': 'text/javascript',
                '.ts': 'text/typescript',
                '.tsx': 'text/typescript',
                '.jsx': 'text/javascript',
                '.vue': 'text/plain',
                '.svelte': 'text/plain',
                '.py': 'text/x-python',
                '.java': 'text/x-java-source',
                '.kt': 'text/x-kotlin',
                '.kts': 'text/x-kotlin',
                '.go': 'text/x-go',
                '.rs': 'text/x-rust',
                '.c': 'text/x-c',
                '.h': 'text/x-c',
                '.cpp': 'text/x-c++',
                '.cc': 'text/x-c++',
                '.cxx': 'text/x-c++',
                '.hpp': 'text/x-c++',
                '.cs': 'text/plain',
                '.php': 'text/x-php',
                '.rb': 'text/x-ruby',
                '.swift': 'text/x-swift',
                '.scala': 'text/x-scala',
                '.sh': 'text/x-shellscript',
                '.bash': 'text/x-shellscript',
                '.zsh': 'text/x-shellscript',
                '.ps1': 'text/plain',
                '.bat': 'text/plain',
                '.cmd': 'text/plain',
                '.sql': 'application/sql',
                '.csv': 'text/csv',
                '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            }

            const mimeType = mimeTypes[ext] || 'application/octet-stream'

            return {
                success: true,
                data: {
                    filePath,
                    fileName,
                    mimeType,
                    size: info.size,
                    mtimeMs: info.mtimeMs
                }
            }
        } catch (error) {
            return {
                success: false,
                error: String(error)
            }
        }
    })

    ipcMain.handle('read-clipboard-text', () => {
        return readClipboardText()
    })

    // 写纯文本剪贴板：渲染层 navigator.clipboard.writeText 在 document 失焦时
    // （典型的 webview 交互后）必然拒绝，统一走主进程 clipboard。
    ipcMain.handle('write-clipboard-text', async (_event, args: { text?: unknown }) => {
        if (typeof args?.text !== 'string') {
            return { success: false, error: 'invalid text' }
        }
        await writeClipboardText(args.text)
        return { success: true }
    })

    ipcMain.handle('read-clipboard-html', () => {
        return readClipboardHTML()
    })

    ipcMain.handle('read-clipboard-image', async () => {
        try {
            const image = await readClipboardImage()
            if (image.isEmpty()) {
                return { success: false, error: '剪贴板中没有图片' }
            }

            const buffer = image.toPNG()
            const tempDir = await mkdtemp(join(tmpdir(), 'multideck-paste-'))
            const filePath = join(tempDir, 'pasted-image.png')
            await writeFile(filePath, buffer)

            return {
                success: true,
                data: {
                    filePath,
                    fileName: 'pasted-image.png',
                    mimeType: 'image/png',
                    size: buffer.length
                }
            }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    // 不直接信任 renderer 中 File.path，避免虚拟文件/浏览器拖拽产生不可用路径。
    ipcMain.handle('create-temp-upload-file', async (_event, params: {
        fileName: string
        mimeType?: string
        data: ArrayBuffer | Uint8Array
    }) => {
        try {
            if (!params || typeof params.fileName !== 'string' || !params.fileName.trim()) {
                return { success: false, error: '缺少文件名' }
            }

            const safeFileName = basename(params.fileName)
            if (!safeFileName || safeFileName === '.' || safeFileName === '..') {
                return { success: false, error: '文件名无效' }
            }

            const data = params.data
            let bytes: Uint8Array
            if (data instanceof ArrayBuffer) {
                bytes = new Uint8Array(data)
            } else if (ArrayBuffer.isView(data)) {
                bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            } else {
                return { success: false, error: '文件内容无效' }
            }

            const tempDir = await mkdtemp(join(tmpdir(), 'multideck-uploads-'))
            const filePath = join(tempDir, safeFileName)
            await writeFile(filePath, bytes)

            return {
                success: true,
                data: {
                    filePath,
                    fileName: safeFileName,
                    mimeType: params.mimeType || 'application/octet-stream',
                    size: bytes.byteLength
                }
            }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.handle('cleanup-upload-temp', async (_event, filePath: string) => {
        if (!filePath || typeof filePath !== 'string') {
            return { success: false, error: 'invalid filePath' }
        }

        const tempRoot = resolve(tmpdir())
        const targetDir = resolve(dirname(filePath))
        const dirName = basename(targetDir)
        const isAllowed = dirname(targetDir) === tempRoot && dirName.startsWith('multideck-uploads-')
        if (!isAllowed) {
            return { success: false, error: 'path not under multideck upload temp root' }
        }

        try {
            await rm(targetDir, { recursive: true, force: true })
            return { success: true }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    // 渲染层传入 readClipboardImage 返回的 filePath，main 层自行 dirname 取目录
    ipcMain.handle('cleanup-paste-temp', async (_event, filePath: string) => {
        if (!filePath || typeof filePath !== 'string') {
            return { success: false, error: 'invalid filePath' }
        }
        const targetDir = dirname(filePath)
        // 仅允许清理本应用 tmpdir 下的 multideck-paste-* 目录，防止任意路径删除
        const tempRoot = tmpdir()
        const resolved = resolve(targetDir)
        const base = resolve(join(tempRoot, 'multideck-paste-'))
        if (!resolved.startsWith(base)) {
            return { success: false, error: 'path not under multideck-paste temp root' }
        }
        try {
            await rm(resolved, { recursive: true, force: true })
            return { success: true }
        } catch (e) {
            return { success: false, error: String(e) }
        }
    })

    ipcMain.handle('send-mouse-click', async (_event, params: {
        webContentsId: number,
        x: number,
        y: number
    }) => {
        try {
            const { webContents } = require('electron')
            const wc = webContents.fromId(params.webContentsId)

            if (!wc) {
                return { success: false, error: '未找到 webContents' }
            }

            wc.sendInputEvent({
                type: 'mouseDown',
                x: Math.round(params.x),
                y: Math.round(params.y),
                button: 'left',
                clickCount: 1
            })

            await new Promise(r => setTimeout(r, 50))

            wc.sendInputEvent({
                type: 'mouseUp',
                x: Math.round(params.x),
                y: Math.round(params.y),
                button: 'left',
                clickCount: 1
            })

            return { success: true }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.handle('send-mouse-move', async (_event, params: {
        webContentsId: number,
        x: number,
        y: number
    }) => {
        try {
            const { webContents } = require('electron')
            const wc = webContents.fromId(params.webContentsId)

            if (!wc) {
                return { success: false, error: '未找到 webContents' }
            }

            wc.sendInputEvent({
                type: 'mouseMove',
                x: Math.round(params.x),
                y: Math.round(params.y)
            })

            return { success: true }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.handle('dispatch-file-drop', async (_event, params: {
        webContentsId: number
        filePath: string
        x: number
        y: number
    }) => {
        try {
            const { webContents } = require('electron')
            const wc = webContents.fromId(params.webContentsId)

            if (!wc) {
                return { success: false, error: '未找到 webContents' }
            }

            return await dispatchFileDrop(wc, params.filePath, params.x, params.y)
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.handle('store-get', (_event, key: string) => {
        return store.get(key)
    })

    ipcMain.handle('store-set', (_event, key: string, value: unknown) => {
        if (key === 'appearanceTheme' || key === 'appearanceGradientEnabled') throw new Error('外观设置请通过专用接口保存')
        if (key === 'history' || key === 'summaryHistory' || key === 'historyStorageVersion') throw new Error('历史数据请通过专用接口保存')
        store.set(key, value)
    })

    ipcMain.handle('store-delete', (_event, key: string) => {
        if (key === 'appearanceTheme' || key === 'appearanceGradientEnabled') throw new Error('外观设置不可直接删除')
        if (key === 'history' || key === 'summaryHistory' || key === 'historyStorageVersion') throw new Error('历史数据请通过专用接口删除')
        store.delete(key)
    })

    ipcMain.handle('summary-prompts-bootstrap', async (_event, prompts: SummaryPromptFileItem[]) => {
        await bootstrapSummaryPrompts(Array.isArray(prompts) ? prompts : [])
    })

    ipcMain.handle('summary-prompts-list', async () => {
        return await listSummaryPrompts()
    })

    ipcMain.handle('summary-prompts-write', async (_event, prompt: SummaryPromptFileItem) => {
        await writeSummaryPrompt(prompt)
    })

    ipcMain.handle('summary-prompts-delete', async (_event, id: string) => {
        await deleteSummaryPrompt(id)
    })

    ipcMain.handle('summary-prompts-open-folder', async () => {
        await ensureSummaryPromptsDir()
        await shell.openPath(getSummaryPromptsDir())
    })

    ipcMain.handle('save-image-from-url', async (event, imageUrl: string, defaultDir?: string) => {
        try {
            let defaultName = 'image'
            if (/^data:/i.test(imageUrl)) {
                const mimeMatch = imageUrl.match(/^data:image\/([a-z0-9.+-]+)(?:;|,)/i)
                const rawExt = mimeMatch?.[1]?.toLowerCase()
                const ext =
                    rawExt === 'jpeg'
                        ? 'jpg'
                        : rawExt === 'svg+xml'
                            ? 'svg'
                            : rawExt === 'x-icon' || rawExt === 'vnd.microsoft.icon'
                                ? 'ico'
                                : rawExt || 'png'
                defaultName = `image.${ext}`
            } else {
                try {
                    const u = new URL(imageUrl)
                    const base = basename(u.pathname) || ''
                    defaultName = base || defaultName
                } catch {
                    // URL 解析失败时使用默认文件名
                }
            }

            let defaultPath = defaultName
            if (typeof defaultDir === 'string' && defaultDir.trim()) {
                const candidateDir = defaultDir.trim()
                const isValidDir = await stat(candidateDir).then((s) => s.isDirectory()).catch(() => false)
                if (isValidDir) {
                    defaultPath = join(candidateDir, defaultName)
                }
            }

            const owner = BrowserWindow.fromWebContents(event.sender)
            const dialogOptions: Electron.SaveDialogOptions = {
                title: '图片另存为',
                defaultPath,
                filters: [
                    { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] },
                    { name: '所有文件', extensions: ['*'] }
                ]
            }
            const result =
                owner && !owner.isDestroyed()
                    ? await dialog.showSaveDialog(owner, dialogOptions)
                    : await dialog.showSaveDialog(dialogOptions)
            if (result.canceled || !result.filePath) {
                return { success: false, error: '用户取消' }
            }
            const filePath = result.filePath

            if (/^data:/i.test(imageUrl)) {
                const commaIndex = imageUrl.indexOf(',')
                if (commaIndex === -1) return { success: false, error: '无效图片数据' }
                const header = imageUrl.slice(5, commaIndex)
                const payload = imageUrl.slice(commaIndex + 1)
                let content: Buffer
                if (/(?:^|;)base64(?:;|$)/i.test(header)) {
                    const normalized = payload.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
                    content = Buffer.from(normalized, 'base64')
                } else {
                    let decoded = payload
                    try {
                        decoded = decodeURIComponent(payload)
                    } catch {
                        // 保留原始文本
                    }
                    content = Buffer.from(decoded, 'utf8')
                }
                await writeFile(filePath, content)
                return { success: true, filePath }
            }

            // 工作台 HTML 预览内嵌图片走自定义协议，主进程不能 fetch，需要走白名单解析后复制本地文件
            if (imageUrl.startsWith(`${WORKBENCH_FILE_SCHEME}://`)) {
                const realPath = await resolveWorkbenchFileRequest(imageUrl)
                if (!realPath) {
                    return { success: false, error: '图片路径不在已授权工作区内' }
                }
                const { copyFile } = await import('fs/promises')
                await copyFile(realPath, filePath)
                return { success: true, filePath }
            }

            const response = await fetch(imageUrl)
            if (!response.ok) {
                return { success: false, error: `下载失败: ${response.status} ${response.statusText}` }
            }
            const arrayBuffer = await response.arrayBuffer()
            const buffer = Buffer.from(arrayBuffer)
            await writeFile(filePath, buffer)
            return { success: true, filePath }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    ipcMain.handle('write-temp-markdown', async (_event, params: {
        content: string
        fileName?: string
    }) => {
        try {
            const tempDir = await mkdtemp(join(tmpdir(), 'multideck-uploads-'))
            const fileName = params.fileName || `multideck-summary-${Date.now()}.md`
            const filePath = join(tempDir, fileName)
            await writeFile(filePath, params.content, 'utf-8')
            return { success: true, filePath }
        } catch (error) {
            return { success: false, error: String(error) }
        }
    })

    /**
     * Gemini Deep Research Canvas 直取：主框架正文由渲染层 executeJavaScript 先行抓取，
     * 这里专职用 CDP flatten auto-attach 钻进 OOPIF 插图帧拿完整 HTML。
     * 不碰剪贴板、不点击页面；debugger 只拆自己挂上的附着，借用他人通道时保持原权。
     */
    ipcMain.handle('gemini-canvas:extract-frames', async (_event, payload: {
        webContentsId: number
        mainFrame: GeminiCanvasMainFramePayload
    }) => {
        const wc = webContents.fromId(payload?.webContentsId)
        if (!wc || wc.isDestroyed()) return { success: false, error: '目标 Webview 已失效' }
        const mainFrame = payload?.mainFrame
        if (!mainFrame?.found || !mainFrame.reportHtml) return { success: false, error: 'Canvas 正文抓取结果为空' }

        let attachedByUs = false
        const figureSessions = new Map<string, { url: string }>()
        const onMessage = (_event: Electron.Event, method: string, params: { sessionId?: string; targetInfo?: { type?: string; url?: string } }, eventSessionId: string): void => {
            if (method !== 'Target.attachedToTarget') return
            const info = params?.targetInfo
            const childSessionId = params?.sessionId || eventSessionId
            if (!childSessionId || info?.type !== 'iframe') return
            figureSessions.set(childSessionId, { url: info.url || '' })
        }

        const send = (method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown> =>
            withTimeout(wc.debugger.sendCommand(method, params ?? {}, sessionId) as Promise<unknown>, 8000, `CDP ${method}`)

        try {
            if (!wc.debugger.isAttached()) {
                wc.debugger.attach('1.3')
                attachedByUs = true
            }
            wc.debugger.on('message', onMessage)
            await send('Page.enable')
            await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })

            // flatten 模式会对既有 OOPIF 重放 attachedToTarget；两轮窗口覆盖慢加载的插图帧
            const figureScript = generateGeminiCanvasFigureExtractScript()
            const figures: GeminiCanvasFigureFrame[] = []
            const seenDocs = new Set<string>()
            const collectRound = async (): Promise<void> => {
                for (const [childSessionId] of figureSessions) {
                    try {
                        const result = await send('Runtime.evaluate', {
                            expression: figureScript,
                            returnByValue: true
                        }, childSessionId) as { result?: { value?: { isFigure?: boolean; html?: string; url?: string; title?: string; screenY?: number } } }
                        const value = result?.result?.value
                        if (!value?.isFigure || !value.html) continue
                        const dedupeKey = `${value.html.length}:${value.html.slice(0, 2000)}`
                        if (seenDocs.has(dedupeKey)) continue
                        seenDocs.add(dedupeKey)
                        figures.push({
                            html: value.html,
                            url: value.url || figureSessions.get(childSessionId)?.url || '',
                            title: value.title || '',
                            screenY: typeof value.screenY === 'number' ? value.screenY : 0
                        })
                    } catch {
                        // 子目标可能已销毁或正在跨站导航，单帧失败不拖垮整体提取
                    }
                }
            }
            for (let round = 0; round < 3; round++) {
                await new Promise((resolvePromise) => setTimeout(resolvePromise, round === 0 ? 250 : 400))
                await collectRound()
                const expected = mainFrame.figureCount ?? 0
                if (expected === 0 || figures.length >= expected) break
            }
            figures.sort((a, b) => a.screenY - b.screenY)

            const data: GeminiCanvasExtractedData = {
                reportHtml: mainFrame.reportHtml,
                sources: mainFrame.sources ?? [],
                canvasTitle: mainFrame.canvasTitle ?? '',
                pageUrl: mainFrame.url ?? wc.getURL(),
                figureCount: mainFrame.figureCount ?? 0,
                tableCount: mainFrame.tableCount ?? 0,
                citationCount: mainFrame.citationCount ?? 0,
                figures
            }
            return { success: true, data }
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) }
        } finally {
            wc.debugger.off('message', onMessage)
            try {
                if (!wc.isDestroyed() && wc.debugger.isAttached()) {
                    await wc.debugger.sendCommand('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }).catch(() => undefined)
                }
            } catch {
                // 通道状态复位失败不影响提取结果
            }
            if (attachedByUs) {
                try {
                    if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach()
                } catch {
                    // guest 销毁竞态下 detach 抛错无害
                }
            }
        }
    })
}
