

import { app, BrowserWindow, globalShortcut, ipcMain, powerMonitor, protocol, net, session } from 'electron'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { randomUUID } from 'crypto'
import { extname, join } from 'path'
import { createReadStream, statSync } from 'fs'
import { readFile, readdir, rm, stat } from 'fs/promises'
import { Readable } from 'stream'
import { tmpdir } from 'os'
import Store from 'electron-store'
import { initSummaryPrompts } from './summaryPrompts'
import { registerIpcHandlers, teardownGenofficeRenderer } from './ipcHandlers'
import { initShortcutManager } from './shortcutManager'
import { installMacAppMenu } from './macAppMenu'
import { createWindow, getMainWindow, getToolbarWindow, openBrowserWindowInternal, setQuitting, createTray, destroyTray, createQuickWindow, createToolbarWindow, hideToolbarWindow, getNoteManager, setAppearanceThemeService } from './webviewManager'
import { AppThemeService } from './services/AppThemeService'
import { startInputHook, stopInputHook } from './inputHookManager'
import { sessionManager } from './services/SessionManager'
import { externalBrowserAuthService } from './services/externalBrowserAuthService'
import { automationService } from './services/AutomationService'
import { authStateService } from './services/AuthStateService'
import { agentTaskService } from './services/AgentTaskService'
import { startDaemonServer, stopDaemonServer } from './daemon/ipcServer'
import { writeCliManifest } from './cliIntegration'
import { initUpdateChecker, shutdownUpdateChecker, type UpdateQuitResult } from './updater/checker'
import type { AppQuitProblem, AppQuitRequest, AppQuitResponse } from '../shared/types/update'
import { getSelectionToolbarEnabled, setSelectionToolbarEnabled } from './selectionToolbarManager'
import {
  resolveWorkbenchFileRequest,
  MEDIA_MIME_TYPES,
  releaseWorkspaceOwnersForWebContents,
  mostRecentRegisteredWorkspaceRoot,
  isWorkspaceRegistered,
  unwatchAllWorkspaces,
  WORKBENCH_FILE_SCHEME
} from './services/workbenchService'
import { initWorkbenchDownloadService } from './services/workbenchDownloadService'
import { initWebviewMemoryMonitor, stopWebviewMemoryMonitor } from './services/webviewMemoryMonitor'
import { initAgentRuntimeEnv } from './services/agentRuntimeEnv'
import { applyInstanceUserDataDir, getInstanceId, getDebugPort } from './instanceContext'
import { migrateLegacyUserData } from './userDataMigration'
import { pathToFileURL } from 'url'
import {
  buildWorkbenchHtmlEditDocument,
  buildWorkbenchHtmlEditStyle,
  WORKBENCH_HTML_EDIT_QUERY,
  WORKBENCH_HTML_EDIT_RUNTIME,
  WORKBENCH_HTML_EDIT_RUNTIME_QUERY,
  WORKBENCH_HTML_EDIT_STYLE_QUERY
} from '../shared/utils/workbenchHtmlEditor'
import {
  WORKBENCH_HTML_ANNOTATION_QUERY,
  WORKBENCH_HTML_ANNOTATION_RUNTIME_QUERY,
  WORKBENCH_HTML_ANNOTATION_STYLE_QUERY
} from '../shared/types/htmlAnnotations'
import {
  buildWorkbenchHtmlAnnotationDocument,
  WORKBENCH_HTML_ANNOTATION_RUNTIME,
  WORKBENCH_HTML_ANNOTATION_STYLE
} from '../shared/utils/workbenchHtmlAnnotations'
import {
  buildWorkbenchHtmlEmbedDocument,
  WORKBENCH_HTML_EMBED_AUTORESIZE_QUERY,
  WORKBENCH_HTML_EMBED_FRAME_QUERY,
  WORKBENCH_HTML_EMBED_QUERY
} from '../shared/utils/workbenchHtmlEmbed'
import { WORKBENCH_IFRAME_THEME_QUERY } from '../shared/utils/iframeScrollbar'
import {
  AUDIO_EXTENSIONS,
  HTML_PREVIEW_MAX_BYTES,
  VIDEO_EXTENSIONS
} from '../shared/types/workbench'
import { WORKBENCH_EPUB_HOST } from '../shared/utils/epubRuntime'
import { handleWorkbenchEpubProtocolRequest } from './services/epubService'

const QUIT_GUARD_TIMEOUT_MS = 60_000

interface PendingQuitRequest {
  requestId: string
  reason: AppQuitRequest['reason']
  timer: ReturnType<typeof setTimeout>
  resolve: (result: UpdateQuitResult) => void
}

function isAppQuitProblem(value: unknown): value is AppQuitProblem {
  return value === 'WORK_ACTIVE' || value === 'SAVE_DECLINED' || value === 'SAVE_FAILED' || value === 'QUIT_TIMEOUT'
}

function normalizeQuitProblem(value: unknown): AppQuitProblem {
  return isAppQuitProblem(value) ? value : 'SAVE_DECLINED'
}

function parseAppQuitResponse(value: unknown): AppQuitResponse | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (typeof raw.requestId !== 'string' || raw.requestId.length === 0 || raw.requestId.length > 128) {
    return null
  }
  if (typeof raw.allow !== 'boolean') return null
  if (raw.problem !== undefined && !isAppQuitProblem(raw.problem)) return null
  return raw.problem === undefined
    ? { requestId: raw.requestId, allow: raw.allow }
    : { requestId: raw.requestId, allow: raw.allow, problem: raw.problem }
}

// Electron 45（Chromium 156）Windows 保持默认 ANGLE D3D11 后端：历史 Electron 28 的 use-angle=gl
// 在当前内核下会禁用 2D GPU 光栅化并与透明窗口触发 GPU 进程崩溃退化为纯软件渲染。

// workbench-file:// 声明为特权 scheme，须在 app.ready 前注册。
// stream:true 保证图片/HTML 资源流式加载；PDF 改走受信 IPC 分段，
// 不启用 corsEnabled，避免共享 Session 里的远程 AI 页面读取本地文件。
protocol.registerSchemesAsPrivileged([
  {
    scheme: WORKBENCH_FILE_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true
    }
  }
])

export function getDataPath(): string {
  return app.getPath('userData')
}

async function cleanupTempUploadDirs(): Promise<void> {
  try {
    const tempRoot = tmpdir()
    const entries = await readdir(tempRoot, { withFileTypes: true })

    const multideckDirs = entries
      .filter(e => e.isDirectory() && (e.name.startsWith('multideck-uploads-') || e.name.startsWith('multideck-paste-')))
      .map(e => join(tempRoot, e.name))

    for (const dir of multideckDirs) {
      try {
        await rm(dir, { recursive: true, force: true })
        console.log('[Main] 清理临时目录:', dir)
      } catch (e) {
        console.warn('[Main] 清理临时目录失败:', dir, e)
      }
    }

    const multideckVbs = entries
      .filter(e => e.isFile() && e.name.startsWith('multideck-copy-') && e.name.endsWith('.vbs'))
      .map(e => join(tempRoot, e.name))

    for (const file of multideckVbs) {
      try {
        await rm(file, { force: true })
        console.log('[Main] 清理残留 VBS:', file)
      } catch (e) {
        console.warn('[Main] 清理 VBS 失败:', file, e)
      }
    }
  } catch (e) {
    console.warn('[Main] 读取临时目录失败:', e)
  }
}

type ParsedByteRange = { start: number; end: number } | 'full' | 'unsatisfiable'

function parseByteRange(value: string | null, size: number): ParsedByteRange {
  if (!value) return 'full'
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim())
  if (!match || (!match[1] && !match[2])) return 'unsatisfiable'
  if (size <= 0) return 'unsatisfiable'

  if (!match[1]) {
    const suffixLength = Number(match[2])
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return 'unsatisfiable'
    return {
      start: Math.max(size - suffixLength, 0),
      end: size - 1
    }
  }

  const start = Number(match[1])
  if (!Number.isFinite(start) || start < 0 || start >= size) return 'unsatisfiable'
  const requestedEnd = match[2] ? Number(match[2]) : size - 1
  if (!Number.isFinite(requestedEnd) || requestedEnd < start) return 'unsatisfiable'

  return {
    start,
    end: Math.min(requestedEnd, size - 1)
  }
}

async function createWorkbenchMediaResponse(
  request: Request,
  realPath: string,
  extension: string
): Promise<Response> {
  const fileStat = await stat(realPath)
  const contentType = MEDIA_MIME_TYPES[extension] || 'application/octet-stream'
  const range = parseByteRange(request.headers.get('range'), fileStat.size)

  if (range === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: {
        'accept-ranges': 'bytes',
        'content-range': `bytes */${fileStat.size}`
      }
    })
  }

  if (range === 'full') {
    return new Response(
      Readable.toWeb(createReadStream(realPath)) as unknown as BodyInit,
      {
        status: 200,
        headers: {
          'accept-ranges': 'bytes',
          'content-type': contentType,
          'content-length': String(fileStat.size)
        }
      }
    )
  }

  return new Response(
    Readable.toWeb(createReadStream(realPath, { start: range.start, end: range.end })) as unknown as BodyInit,
    {
      status: 206,
      headers: {
        'accept-ranges': 'bytes',
        'content-type': contentType,
        'content-length': String(range.end - range.start + 1),
        'content-range': `bytes ${range.start}-${range.end}/${fileStat.size}`
      }
    }
  )
}

// 开发版数据根与打包版隔离：dev 的 app.getName() 取 package.json name（multideck，小写），
// Windows/macOS 大小写不敏感文件系统下与打包版 productName（MultiDeck）指向同一目录，
// dev 实例的运行残留会让打包版迁移误判"目标已存在"而静默跳过（实测发生过一次）。
// dev 统一落到 <appData>/multideck-dev，与探测文档中的 -dev 约定对齐。
if (!app.isPackaged) {
  app.setPath('userData', join(app.getPath('appData'), `${app.getName()}-dev`))
}

// 并行开发实例：声明 MULTIDECK_INSTANCE 时先把 userData 重定向到 instance-<id>，
// 单实例锁按 userData 粒度生效，重定向后不同实例 ID 互不阻塞、相同 ID 仍聚焦已有窗口。
applyInstanceUserDataDir()
// 品牌更名迁移：打包版把遗留 MultiChat 数据目录整体搬到新 userData 根，
// 必须赶在单实例锁（互斥键由 userData 派生）与任何读写数据目录的逻辑之前。
migrateLegacyUserData()

const gotTheLock = app.requestSingleInstanceLock()

if (!gotTheLock) {
  app.quit()
} else {
  let quitGuardReady = false
  let quitConfirmed = false
  let pendingQuitRequest: PendingQuitRequest | null = null

  const beginQuitRequest = (reason: AppQuitRequest['reason']): Promise<UpdateQuitResult> => {
    const mainWindow = getMainWindow()
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) {
      return Promise.resolve({ allowed: false, problem: 'QUIT_TIMEOUT' })
    }
    if (pendingQuitRequest) {
      return Promise.resolve({ allowed: false, problem: 'QUIT_TIMEOUT' })
    }
    const requestId = randomUUID()
    return new Promise<UpdateQuitResult>((resolve) => {
      const timer = setTimeout(() => {
        if (pendingQuitRequest?.requestId !== requestId) return
        pendingQuitRequest = null
        resolve({ allowed: false, problem: 'QUIT_TIMEOUT' })
      }, QUIT_GUARD_TIMEOUT_MS)
      pendingQuitRequest = { requestId, reason, timer, resolve }
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      const request: AppQuitRequest = { requestId, reason }
      mainWindow.webContents.send('app:quit-requested', request)
    })
  }

  const settleQuitResponse = (response: AppQuitResponse): void => {
    const pending = pendingQuitRequest
    if (!pending || pending.requestId !== response.requestId) return
    pendingQuitRequest = null
    clearTimeout(pending.timer)
    if (pending.reason === 'update') {
      pending.resolve(
        response.allow
          ? { allowed: true }
          : { allowed: false, problem: normalizeQuitProblem(response.problem) }
      )
      return
    }
    if (response.allow) {
      quitConfirmed = true
      app.quit()
    }
    pending.resolve(
      response.allow
        ? { allowed: true }
        : { allowed: false, problem: normalizeQuitProblem(response.problem) }
    )
  }

  app.on('second-instance', () => {
    const mainWindow = getMainWindow()
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    } else {
      createWindow()
    }
  })

  const dataPath = getDataPath()
  console.log('[Main] 数据目录:', dataPath)

  initSummaryPrompts(dataPath)

  const store = new Store({
    name: is.dev ? 'config-dev' : 'config',
    cwd: dataPath
  })
  const appThemeService = new AppThemeService(store, getMainWindow, getToolbarWindow)
  setAppearanceThemeService(appThemeService)
  ipcMain.on('appearance:get-state-sync', (event) => { event.returnValue = appThemeService.getState() })

  // Agent 运行时环境注入（MULTIDECK_AGENT_DIR / MULTIDECK_RUNTIME_DIR / shim PATH）。
  // 必须在任何 Agent 会话创建之前完成；ELECTRON_RUN_AS_NODE 绝不在这里设置，
  // 见 agentRuntimeEnv.ts 头部说明。
  initAgentRuntimeEnv(store)

  // 首次创建配置时默认打开划词工具条；已经显式保存过开关状态时保持用户选择。
  if (!store.has('selectionToolbarEnabled')) {
    store.set('selectionToolbarEnabled', true)
  }
  // Agent 变更审阅默认开启（保留现状语义）；用户可在设置中关闭（默认全部接受）。
  if (!store.has('agentDiffReviewEnabled')) {
    store.set('agentDiffReviewEnabled', true)
  }

  // 1. 禁用 Blink Automation 控制标识，避免被 Cloudflare Turnstile 等真人验证拦截
  app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')
  // 2. 禁用 QUIC (HTTP/3) 协议，避免在 Clash Verge/TUN 虚拟网卡模式下 UDP 443 转发丢包导致页面假死空白
  app.commandLine.appendSwitch('disable-quic')
  // 开发态暴露 CDP 端口，便于直接检查 webview 内真实 DOM（注入按钮排障）
  if (!app.isPackaged) {
    if (process.env.MULTIDECK_DISABLE_CDP !== '1') {
      // 实例化运行时端口按实例 ID 哈希派生，避免并行实例争抢 9223
      const debugPort = getDebugPort()
      console.log('[Main] CDP 调试端口:', debugPort, getInstanceId() ? `(实例 ${getInstanceId()})` : '')
      app.commandLine.appendSwitch('remote-debugging-port', String(debugPort))
      app.commandLine.appendSwitch('remote-allow-origins', `http://127.0.0.1:${debugPort}`)
    }
    // CDP 无头验收场景：窗口被遮挡时 Chromium 默认把页面标 hidden、停摆 rAF
    // 且不派发 scroll 事件，性能测量与滚动补测验证全部失效——开发/测量实例
    // 禁用遮挡降权，不影响打包发行版（此分支仅在 unpackaged 时执行）
    app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
    app.commandLine.appendSwitch('disable-renderer-backgrounding')
    app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
  }

  app.whenReady().then(async () => {
    appThemeService.initialize()

    installMacAppMenu()

    void cleanupTempUploadDirs()

    electronApp.setAppUserModelId('com.multichat.app')

    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    agentTaskService.init(dataPath)
    const ipcRuntime = await registerIpcHandlers(store, getMainWindow, openBrowserWindowInternal, () => {
      // 备份恢复后的引导重启：用户已在恢复结果页明确确认，跳过退出确认对话。
      quitConfirmed = true
      app.relaunch()
      app.quit()
    }, appThemeService)

    ipcMain.on('app:quit-guard-ready', (event) => {
      const mainWindow = getMainWindow()
      if (
        mainWindow &&
        !mainWindow.isDestroyed() &&
        event.sender === mainWindow.webContents &&
        event.senderFrame === event.sender.mainFrame
      ) {
        quitGuardReady = true
      }
    })
    ipcMain.on('app:quit-response', (event, payload: unknown) => {
      const mainWindow = getMainWindow()
      if (
        !mainWindow ||
        mainWindow.isDestroyed() ||
        event.sender !== mainWindow.webContents ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        return
      }
      const response = parseAppQuitResponse(payload)
      if (response) settleQuitResponse(response)
    })

    // AI Webview 的下载弹出系统保存框，默认目录按模式分流：
    // - 文档工作台：当前工作区（lastWorkspacePath 已注册 → 最近活跃已注册 → lastWorkspacePath）；
    // - 自由组合：用户上次在保存框里选的目录（free_lastDownloadDir），没有则保持 Electron 默认；
    // - 其余模式（多 AI/任务分配/辩论）：保持 Electron 默认保存路径。
    // 自由组合的文件/Agent/导图面板同样会注册工作区，不能回落注册池——
    // 否则网页下载的默认位置会被劫持进文档工作台。
    // 仅接管主窗口内 Webview 的下载；快捷窗口等独立窗口同样保持 Electron 默认路径。
    const FREE_LAST_DOWNLOAD_DIR_KEY = 'free_lastDownloadDir'
    const readFreeLastDownloadDir = (): string | null => {
      const raw = store.get(FREE_LAST_DOWNLOAD_DIR_KEY)
      if (typeof raw !== 'string' || !raw.trim()) return null
      const dir = raw.trim()
      try {
        return statSync(dir).isDirectory() ? dir : null
      } catch {
        return null
      }
    }
    initWorkbenchDownloadService(
      (sourceWebContents) => {
        const main = getMainWindow()
        if (!main || main.isDestroyed() || sourceWebContents.hostWebContents !== main.webContents) {
          return null
        }
        const mode = store.get('productMode')
        if (mode === 'free_workbench') return readFreeLastDownloadDir()
        if (mode !== 'workbench') return null
        const lastRaw = store.get('workbench_lastWorkspacePath')
        const lastRoot = typeof lastRaw === 'string' && lastRaw.trim() ? lastRaw : null
        if (lastRoot && isWorkspaceRegistered(lastRoot)) return lastRoot
        const recent = mostRecentRegisteredWorkspaceRoot()
        if (recent) return recent
        return lastRoot
      },
      (chosenDir, sourceWebContents) => {
        // 只记忆主窗口自由组合模式的选择：文档工作台仍以工作区为默认，
        // 快捷窗口等独立窗口的保存框不改写自由模式的记忆。
        const main = getMainWindow()
        if (!main || main.isDestroyed() || sourceWebContents.hostWebContents !== main.webContents) return
        if (store.get('productMode') !== 'free_workbench') return
        store.set(FREE_LAST_DOWNLOAD_DIR_KEY, chosenDir)
      }
    )

    // 渲染进程销毁兜底：清理其名下全部工作区 owner 引用（防 pane 关闭漏发 release）。
    app.on('web-contents-created', (_event, contents) => {
      contents.once('destroyed', () => {
        releaseWorkspaceOwnersForWebContents(contents.id)
        teardownGenofficeRenderer(contents.id)
      })
    })

    // 内存压力与渲染进程崩溃回收通知（阈值常量见 shared/types/systemEvents.ts）。
    initWebviewMemoryMonitor()

    // 注册 workbench-file:// 流式协议（挂在 persist:shared session，覆盖主 renderer 预览）。
    // 图片与 HTML 资源走协议加载；PDF 走 IPC Range，避免自定义协议向远程 webview 开放 fetch/CORS。
    // 白名单校验在 resolveWorkbenchFileRequest 内完成（仅已授权 workspace 根目录内文件）。
    try {
      const sharedSession = session.fromPartition('persist:shared')
      sharedSession.protocol.handle(WORKBENCH_FILE_SCHEME, async (request) => {
        let parsedRequestUrl: URL | null = null
        try {
          parsedRequestUrl = new URL(request.url)
        } catch {
          parsedRequestUrl = null
        }
        if (parsedRequestUrl?.hostname === WORKBENCH_EPUB_HOST) {
          return handleWorkbenchEpubProtocolRequest(request)
        }
        const realPath = await resolveWorkbenchFileRequest(request.url)
        if (!realPath) {
          return new Response('Forbidden', { status: 403 })
        }
        const requestUrl = new URL(request.url)
        const extension = extname(realPath).toLowerCase()
        const isHtml = extension === '.html' || extension === '.htm'

        // 媒体预览按扩展名分流；Range 必须由协议层直接处理，保持图片/HTML 的 net.fetch 路径不变。
        if (VIDEO_EXTENSIONS.has(extension) || AUDIO_EXTENSIONS.has(extension)) {
          try {
            return await createWorkbenchMediaResponse(request, realPath, extension)
          } catch (err) {
            console.error('[Main] 读取工作台媒体文件失败:', err)
            return new Response('Media unavailable', { status: 500 })
          }
        }

        // 标注预览：运行时只画高亮和转发选区，评论与持久化留在宿主 renderer。
        if (isHtml && requestUrl.searchParams.get(WORKBENCH_HTML_ANNOTATION_RUNTIME_QUERY) === '1') {
          return new Response(WORKBENCH_HTML_ANNOTATION_RUNTIME, {
            headers: {
              'content-type': 'text/javascript; charset=utf-8',
              'cache-control': 'no-store'
            }
          })
        }
        if (isHtml && requestUrl.searchParams.get(WORKBENCH_HTML_ANNOTATION_STYLE_QUERY) === '1') {
          return new Response(WORKBENCH_HTML_ANNOTATION_STYLE, {
            headers: {
              'content-type': 'text/css; charset=utf-8',
              'cache-control': 'no-store'
            }
          })
        }
        if (isHtml && requestUrl.searchParams.get(WORKBENCH_HTML_ANNOTATION_QUERY) === '1') {
          try {
            const info = await stat(realPath)
            if (info.size > HTML_PREVIEW_MAX_BYTES) {
              return new Response('Preview exceeds size limit', { status: 413 })
            }
            const html = await readFile(realPath, 'utf8')
            const legacyPath = requestUrl.searchParams.get('path')
            const resourceUrl = (queryKey: string): string => {
              const url = new URL(request.url)
              url.search = ''
              if (legacyPath) url.searchParams.set('path', legacyPath)
              url.searchParams.set(queryKey, '1')
              return url.toString()
            }
            return new Response(
              buildWorkbenchHtmlAnnotationDocument(
                html,
                resourceUrl(WORKBENCH_HTML_ANNOTATION_RUNTIME_QUERY),
                resourceUrl(WORKBENCH_HTML_ANNOTATION_STYLE_QUERY)
              ),
              {
                headers: {
                  'content-type': 'text/html; charset=utf-8',
                  'cache-control': 'no-store'
                }
              }
            )
          } catch (err) {
            console.error('[Main] 读取 HTML 标注预览失败:', err)
            return new Response('Preview unavailable', { status: 500 })
          }
        }

        // 可视化编辑：同一路径用专用 query 提供编辑文档、样式与运行时。
        // 三份资源都保持 workbench-file:// 同源，预览 iframe 仍只开 allow-scripts。
        if (isHtml && requestUrl.searchParams.get(WORKBENCH_HTML_EDIT_RUNTIME_QUERY) === '1') {
          return new Response(WORKBENCH_HTML_EDIT_RUNTIME, {
            headers: {
              'content-type': 'text/javascript; charset=utf-8',
              'cache-control': 'no-store'
            }
          })
        }
        if (isHtml && requestUrl.searchParams.get(WORKBENCH_HTML_EDIT_STYLE_QUERY) === '1') {
          const iframeTheme =
            requestUrl.searchParams.get(WORKBENCH_IFRAME_THEME_QUERY) === 'dark' ? 'dark' : 'light'
          return new Response(buildWorkbenchHtmlEditStyle(iframeTheme), {
            headers: {
              'content-type': 'text/css; charset=utf-8',
              'cache-control': 'no-store'
            }
          })
        }
        if (isHtml && requestUrl.searchParams.get(WORKBENCH_HTML_EDIT_QUERY) === '1') {
          try {
            const info = await stat(realPath)
            if (info.size > HTML_PREVIEW_MAX_BYTES) {
              return new Response('Preview exceeds size limit', { status: 413 })
            }
            const html = await readFile(realPath, 'utf8')
            const legacyPath = requestUrl.searchParams.get('path')
            const iframeTheme = requestUrl.searchParams.get(WORKBENCH_IFRAME_THEME_QUERY)
            const resourceUrl = (queryKey: string): string => {
              const url = new URL(request.url)
              url.search = ''
              if (legacyPath) url.searchParams.set('path', legacyPath)
              if (iframeTheme) url.searchParams.set(WORKBENCH_IFRAME_THEME_QUERY, iframeTheme)
              url.searchParams.set(queryKey, '1')
              return url.toString()
            }
            return new Response(
              buildWorkbenchHtmlEditDocument(
                html,
                resourceUrl(WORKBENCH_HTML_EDIT_RUNTIME_QUERY),
                resourceUrl(WORKBENCH_HTML_EDIT_STYLE_QUERY)
              ),
              {
                headers: {
                  'content-type': 'text/html; charset=utf-8',
                  'cache-control': 'no-store'
                }
              }
            )
          } catch (err) {
            console.error('[Main] 读取 HTML 编辑预览失败:', err)
            return new Response('Preview unavailable', { status: 500 })
          }
        }
        // Markdown 外部 HTML 嵌入预览：保留 workbench-file:// 目录层级解析相对资源，仅注入高度桥接脚本，iframe 仍保持无 allow-same-origin 隔离。
        if (isHtml && requestUrl.searchParams.get(WORKBENCH_HTML_EMBED_QUERY) === '1') {
          try {
            const info = await stat(realPath)
            if (info.size > HTML_PREVIEW_MAX_BYTES) {
              return new Response('Preview exceeds size limit', { status: 413 })
            }
            const html = await readFile(realPath, 'utf8')
            const frameId = requestUrl.searchParams.get(WORKBENCH_HTML_EMBED_FRAME_QUERY) || 'embed'
            const autoResize = requestUrl.searchParams.get(WORKBENCH_HTML_EMBED_AUTORESIZE_QUERY) !== '0'
            return new Response(
              buildWorkbenchHtmlEmbedDocument(html, { frameId, autoResize }),
              {
                headers: {
                  'content-type': 'text/html; charset=utf-8',
                  'cache-control': 'no-store'
                }
              }
            )
          } catch (err) {
            console.error('[Main] 读取 HTML 嵌入预览失败:', err)
            return new Response('Preview unavailable', { status: 500 })
          }
        }
        return net.fetch(pathToFileURL(realPath).toString(), {
          bypassCustomProtocolHandlers: true
        })
      })
    } catch (err) {
      console.error('[Main] 注册 workbench-file 协议失败:', err)
    }

    createWindow()
    createQuickWindow(store)
    createTray(
      () => getSelectionToolbarEnabled(store),
      (enabled) => setSelectionToolbarEnabled(store, enabled)
    )

    // 启动低频更新检查：服务内部会延迟执行，并复用 24 小时缓存。
    // OTA 接管退出前必须先让渲染层保存并允许退出，再复用现有退出确认通道。
    void initUpdateChecker({
      store,
      getMainWindow,
      getWorkBlocker: ipcRuntime.getUpdateWorkBlocker,
      requestUpdateQuit: async () => {
        if (!quitGuardReady) return { allowed: false, problem: 'QUIT_TIMEOUT' }
        return await beginQuitRequest('update')
      },
      confirmUpdateQuit: () => {
        quitConfirmed = true
        app.quit()
      }
    })

    initShortcutManager(store)

    sessionManager.init()
    automationService.init(store)
    authStateService.init(store)

    startDaemonServer(dataPath)
    // 同目录写 cli.json 入口指示文件，供 PATH/注册表之外的进程定位 CLI
    void writeCliManifest(dataPath)

    let lastSelectionToolbarRestartAt = 0
    const stopSelectionToolbarForLifecycle = (reason: string): void => {
      if (store.get('selectionToolbarEnabled', false) !== true) return
      console.warn(`[InputHook] Stopping selection toolbar for ${reason}`)
      stopInputHook()
      hideToolbarWindow()
    }
    const restartSelectionToolbarForLifecycle = (reason: string): void => {
      if (store.get('selectionToolbarEnabled', false) !== true) return
      const now = Date.now()
      if (now - lastSelectionToolbarRestartAt < 1000) return
      lastSelectionToolbarRestartAt = now
      console.warn(`[InputHook] Restarting selection toolbar after ${reason}`)
      stopInputHook()
      hideToolbarWindow()
      if (!startInputHook()) {
        console.warn(`[InputHook] Lifecycle restart after ${reason} failed; automatic retry scheduled`)
      }
    }

    // Windows 的低层输入 Hook 和 UIA helper 可能在系统锁屏、解锁、睡眠恢复后
    // 保留旧状态。生命周期恢复时只重建原生监听链路；工具条渲染窗口保持不动，
    // 避免重建 BrowserWindow 后按钮失去交互能力。
    powerMonitor.on('suspend', () => stopSelectionToolbarForLifecycle('system suspend'))
    powerMonitor.on('resume', () => restartSelectionToolbarForLifecycle('system resume'))
    powerMonitor.on('lock-screen', () => stopSelectionToolbarForLifecycle('lock screen'))
    powerMonitor.on('unlock-screen', () => restartSelectionToolbarForLifecycle('screen unlock'))

    if (store.get('selectionToolbarEnabled', false) === true) {
      // 预建隐藏工具条窗口，避免首次触发时现场建窗的瞬时激活抖动（挤掉 Word 迷你工具条等）
      createToolbarWindow()
      if (!startInputHook()) {
        console.warn('[InputHook] Initial start failed; automatic retry scheduled')
      }
    }

    app.on('activate', function () {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('before-quit', (event) => {
    const mainWindow = getMainWindow()
    if (
      !quitConfirmed &&
      quitGuardReady &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      !mainWindow.webContents.isDestroyed()
    ) {
      event.preventDefault()
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
      if (!pendingQuitRequest) void beginQuitRequest('quit')
      return
    }

    shutdownUpdateChecker()
    setQuitting(true)
    agentTaskService.shutdown()
    stopDaemonServer()
    stopInputHook()
    stopWebviewMemoryMonitor()
    sessionManager.destroyAllSessions()
    externalBrowserAuthService.dispose()
    unwatchAllWorkspaces()
    getNoteManager()?.shutdownMindmapState()
    globalShortcut.unregisterAll()
    destroyTray()
  })

  // 所有窗口关闭时不再直接退出应用（让应用保留在系统托盘/后台运行）
  app.on('window-all-closed', () => {
    // 不注销全局快捷键，以便在后台或托盘模式下随时唤醒
  })
}

