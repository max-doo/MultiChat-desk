// windowShell 域 IPC：窗口控制、系统对话框与文件信息、剪贴板、临时文件、
// 输入合成、contextmenu 动作、store 读写、总结提示词文件、图片另存。
// 搬迁自原 ipcHandlers.ts（批次一），通道名与行为保持原样。
import { ipcMain, dialog, clipboard, BrowserWindow, shell, screen } from 'electron'
import { basename, extname, join, dirname, resolve } from 'path'
import { stat, writeFile, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { setMainWindowDualAiMinWidth } from '../webviewManager'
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
import type { IpcContext } from './context'

// Windows 自定义最大化的恢复状态：module-level 而非注册函数局部，
// 防止注册函数被二次调用时静默重置（与单例进程模型语义等价）。
let customMaximizeState: {
    windowId: number
    restoreBounds: Electron.Rectangle
} | null = null

const restoreCustomMaximizedWindowForDrag = (win: BrowserWindow, cursorPoint: Electron.Point): void => {
    if (process.platform !== 'win32' || customMaximizeState?.windowId !== win.id) return

    const maximizedBounds = win.getBounds()
    const restoreBounds = customMaximizeState.restoreBounds
    const workArea = screen.getDisplayNearestPoint(cursorPoint).workArea
    const cursorRatioX = Math.min(1, Math.max(0, (cursorPoint.x - maximizedBounds.x) / maximizedBounds.width))
    const unclampedX = Math.round(cursorPoint.x - restoreBounds.width * cursorRatioX)
    const maxX = Math.max(workArea.x, workArea.x + workArea.width - restoreBounds.width)

    win.setBounds({
        ...restoreBounds,
        x: Math.min(maxX, Math.max(workArea.x, unclampedX)),
        y: workArea.y
    }, false)
    customMaximizeState = null
}

const toggleWindowsCustomMaximize = (win: BrowserWindow): void => {
    if (customMaximizeState?.windowId === win.id) {
        const restoreBounds = customMaximizeState.restoreBounds
        customMaximizeState = null
        win.setBounds(restoreBounds, false)
        return
    }

    // 绕过 Windows 原生 maximize() 的 DWM / Chromium swap-chain 重建。
    // 多 WebView 主窗口在该原生过渡中会短暂显示黑帧。
    const workArea = screen.getDisplayMatching(win.getBounds()).workArea
    customMaximizeState = {
        windowId: win.id,
        restoreBounds: win.getBounds()
    }
    win.setBounds(workArea, false)
}

export function registerWindowShellIpc(ctx: IpcContext): void {
    const { store, getMainWindow } = ctx

    // macOS 使用原生 traffic lights 与 app-region 拖动，不注册 Windows 风格的手动拖动 IPC。
    if (process.platform !== 'darwin') {
      let dragState: {
        windowId: number
        startMousePoint: Electron.Point
        startContentBounds: Electron.Rectangle
        restoredAfterStart: boolean
      } | null = null

      ipcMain.on('window-drag-start', (event) => {
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win) return
        const cursorPoint = screen.getCursorScreenPoint()
        dragState = {
          windowId: win.id,
          startMousePoint: cursorPoint,
          startContentBounds: win.getContentBounds(),
          restoredAfterStart: false
        }
      })

      ipcMain.on('window-drag-move', (event) => {
        if (!dragState) return
        const win = BrowserWindow.fromWebContents(event.sender)
        if (!win || win.id !== dragState.windowId) return

        // 仅在实际发生拖动时（首个 move 事件）才还原最大化窗口，
        // 避免最大化状态下单纯点击标题栏误触发还原。
        if (!dragState.restoredAfterStart) {
          restoreCustomMaximizedWindowForDrag(win, dragState.startMousePoint)
          dragState.startContentBounds = win.getContentBounds()
          dragState.startMousePoint = screen.getCursorScreenPoint()
          dragState.restoredAfterStart = true
        }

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
        if (process.platform === 'win32') {
            toggleWindowsCustomMaximize(win)
        } else if (win.isMaximized()) {
            win.unmaximize()
        } else {
            win.maximize()
        }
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

    // 工作台初始化恢复双 AI 侧栏状态后，渲染层主动同步一次主窗口最小宽度
    // （store-set 只在开关切换时触发，历史持久化状态需要这条显式通道）。
    ipcMain.handle('window-set-dual-ai-min-width', (_event, enabled: boolean) => {
        if (typeof enabled !== 'boolean') return { success: false }
        try {
            setMainWindowDualAiMinWidth(enabled)
            return { success: true }
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) }
        }
    })

    ipcMain.handle('select-file', async () => {
        const result = await dialog.showOpenDialog({
            properties: ['openFile']
        })

        if (result.canceled) return null
        return result.filePaths[0]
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
        return clipboard.readText()
    })

    // 写纯文本剪贴板：渲染层 navigator.clipboard.writeText 在 document 失焦时
    // （典型的 webview 交互后）必然拒绝，统一走主进程 clipboard。
    ipcMain.handle('write-clipboard-text', (_event, args: { text?: unknown }) => {
        if (typeof args?.text !== 'string') {
            return { success: false, error: 'invalid text' }
        }
        clipboard.writeText(args.text)
        return { success: true }
    })

    ipcMain.handle('read-clipboard-html', () => {
        return clipboard.readHTML()
    })

    ipcMain.handle('read-clipboard-image', async () => {
        try {
            const image = clipboard.readImage()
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
        if (key === 'history' || key === 'summaryHistory' || key === 'historyStorageVersion') throw new Error('历史数据请通过专用接口保存')
        store.set(key, value)
        // 工作台双 AI 侧栏开关持久化时，联动调整主窗口最小宽度；
        // 窗口调整失败不应让持久化失败，避免打断渲染层的开关流程。
        if (key === 'workbench_isAiSidebar2Open' && typeof value === 'boolean') {
            try {
                setMainWindowDualAiMinWidth(value)
            } catch (error) {
                console.error('[IPC] 调整主窗口最小宽度失败:', error)
            }
        }
    })

    ipcMain.handle('store-delete', (_event, key: string) => {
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
}
