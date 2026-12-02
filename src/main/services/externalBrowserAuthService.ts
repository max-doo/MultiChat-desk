import { app, BrowserWindow, webContents } from 'electron'
import { execFile, spawn, type ChildProcess } from 'child_process'
import { existsSync, mkdirSync } from 'fs'
import { readdir, rm } from 'fs/promises'
import * as net from 'net'
import { join } from 'path'
import { promisify } from 'util'
import type { ExternalAuthStatus, ExternalGoogleLoginRequest } from '../../shared/types/sessionCookies'
import {
  clearGoogleAuthCookiesOnly,
  exportGoogleCookiesForCdp,
  hasGoogleAuthCookieInRawItems,
  hasGoogleLoginCookie,
  importCookieObjects,
  isGoogleCookieDomain,
  unwrapSigninRedirectUrl
} from './sessionCookieService'

const execFileAsync = promisify(execFile)

export interface DetectedSystemBrowser {
  executablePath: string
  name: 'Chrome' | 'Edge' | 'Chromium'
}

export interface LaunchAndReturnUrls {
  launchUrl: string
  returnUrl: string
  extraDomains: string[]
  isAddAccount: boolean
  isGoogleTargetProduct: boolean
}

interface GlobalWebSocketEvent {
  data?: unknown
}

interface GlobalWebSocketLike {
  addEventListener(type: 'open' | 'close' | 'error', listener: (ev: GlobalWebSocketEvent) => void): void
  addEventListener(type: 'message', listener: (ev: GlobalWebSocketEvent) => void): void
  send(data: string): void
  close(): void
}

type GlobalWebSocketCtor = new (url: string) => GlobalWebSocketLike

const DEFAULT_GEMINI_RETURN_URL = 'https://gemini.google.com/app'
const DEFAULT_THIRD_PARTY_GOOGLE_RETURN_URL = 'https://myaccount.google.com/'
const SERVICE_LOGIN_PREFIX = 'https://accounts.google.com/ServiceLogin?continue='
const ADD_SESSION_PREFIX = 'https://accounts.google.com/AddSession?continue='

export function detectSystemBrowser(): DetectedSystemBrowser | null {
  const candidates: DetectedSystemBrowser[] = []

  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(
      (v): v is string => Boolean(v && v.trim())
    )
    for (const root of roots) {
      candidates.push({
        executablePath: join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        name: 'Chrome'
      })
    }
    const edgeRoots = [process.env['PROGRAMFILES(X86)'], process.env.PROGRAMFILES, process.env.LOCALAPPDATA].filter(
      (v): v is string => Boolean(v && v.trim())
    )
    for (const root of edgeRoots) {
      candidates.push({
        executablePath: join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        name: 'Edge'
      })
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      {
        executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        name: 'Chrome'
      },
      {
        executablePath: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        name: 'Edge'
      }
    )
  } else {
    candidates.push(
      { executablePath: '/usr/bin/google-chrome', name: 'Chrome' },
      { executablePath: '/usr/bin/google-chrome-stable', name: 'Chrome' },
      { executablePath: '/usr/bin/microsoft-edge', name: 'Edge' },
      { executablePath: '/usr/bin/chromium', name: 'Chromium' },
      { executablePath: '/usr/bin/chromium-browser', name: 'Chromium' }
    )
  }

  for (const candidate of candidates) {
    try {
      if (existsSync(candidate.executablePath)) {
        return candidate
      }
    } catch {
      // 忽略无权限路径
    }
  }
  return null
}

function parseHttpsUrl(raw?: string): URL | null {
  if (!raw || typeof raw !== 'string') return null
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' ? parsed : null
  } catch {
    return null
  }
}

function parseHttpOrHttpsUrl(raw?: string): URL | null {
  if (!raw || typeof raw !== 'string') return null
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null
  } catch {
    return null
  }
}

export function isThirdPartyGoogleOAuthUrl(rawUrl: string, sourceUrl?: string): boolean {
  const parsed = parseHttpsUrl(rawUrl)
  if (!parsed || parsed.hostname.toLowerCase() !== 'accounts.google.com') return false

  const lowerPath = parsed.pathname.toLowerCase()
  if (
    lowerPath.startsWith('/addsession') ||
    lowerPath.startsWith('/v3/signin/rejected') ||
    lowerPath.startsWith('/deniedsigninrejected') ||
    lowerPath.startsWith('/logout') ||
    lowerPath.startsWith('/signout') ||
    lowerPath.startsWith('/checkcookie') ||
    lowerPath.startsWith('/rotatecookies') ||
    lowerPath.startsWith('/listaccounts')
  ) {
    return false
  }

  if (
    lowerPath.startsWith('/o/oauth2') ||
    lowerPath.startsWith('/signin/oauth') ||
    lowerPath.startsWith('/gsi/')
  ) {
    return true
  }

  const flowName = (parsed.searchParams.get('flowName') || '').toLowerCase()
  if (
    parsed.searchParams.has('client_id') ||
    parsed.searchParams.has('redirect_uri') ||
    flowName.includes('oauth')
  ) {
    return true
  }

  const continueParam = parsed.searchParams.get('continue')
  if (continueParam) {
    const parsedContinue = parseHttpsUrl(unwrapSigninRedirectUrl(continueParam))
    if (parsedContinue && !isGoogleCookieDomain(parsedContinue.hostname)) {
      return true
    }
  }

  const parsedSource = parseHttpOrHttpsUrl(sourceUrl)
  if (parsedSource && !isGoogleCookieDomain(parsedSource.hostname)) {
    return true
  }

  return false
}

export function resolveLaunchAndReturnUrls(
  targetUrl?: string,
  fallbackReturnUrl?: string,
  addAccount?: boolean
): LaunchAndReturnUrls {
  let returnUrl = DEFAULT_GEMINI_RETURN_URL

  if (fallbackReturnUrl) {
    const unwrappedFallback = unwrapSigninRedirectUrl(fallbackReturnUrl)
    const parsedFallback = parseHttpsUrl(unwrappedFallback)
    if (parsedFallback && parsedFallback.hostname.toLowerCase() !== 'accounts.google.com') {
      returnUrl = parsedFallback.href
    }
  }

  const parsedTarget = parseHttpsUrl(targetUrl)
  const isAddAccount =
    Boolean(addAccount) ||
    Boolean(
      parsedTarget &&
        parsedTarget.hostname.toLowerCase() === 'accounts.google.com' &&
        parsedTarget.pathname.toLowerCase().startsWith('/addsession')
    )

  if (parsedTarget && parsedTarget.hostname.toLowerCase() === 'accounts.google.com') {
    const continueParam = parsedTarget.searchParams.get('continue')
    if (continueParam) {
      const unwrappedContinue = unwrapSigninRedirectUrl(continueParam)
      const parsedContinue = parseHttpsUrl(unwrappedContinue)
      if (parsedContinue && parsedContinue.hostname.toLowerCase() !== 'accounts.google.com') {
        returnUrl = parsedContinue.href
      }
    }
  }

  let isGoogleTargetProduct = true
  try {
    const returnHost = new URL(returnUrl).hostname.toLowerCase()
    isGoogleTargetProduct = isGoogleCookieDomain(returnHost)
  } catch {
    // 忽略异常 URL
  }

  const googleEntryPrefix = isAddAccount ? ADD_SESSION_PREFIX : SERVICE_LOGIN_PREFIX
  // 第三方站点 OAuth（如 ChatGPT/Grok/Claude）在外部浏览器缺乏原页面 OAuth state/PKCE Cookie，
  // 改用干净 Google 登录页先完成 Google 账号登录，同步 Cookie 后再由应用内原会话继续 OAuth。
  const effectiveContinueUrl = isGoogleTargetProduct ? returnUrl : DEFAULT_THIRD_PARTY_GOOGLE_RETURN_URL
  const launchUrl = `${googleEntryPrefix}${encodeURIComponent(effectiveContinueUrl)}`

  return { launchUrl, returnUrl, extraDomains: [], isAddAccount, isGoogleTargetProduct }
}

function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((err) => {
        if (err || !port) {
          reject(err ?? new Error('无法分配本地调试端口'))
          return
        }
        resolve(port)
      })
    })
    server.on('error', reject)
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isProfileLocked(profileDir: string): boolean {
  return (
    existsSync(join(profileDir, 'lockfile')) ||
    existsSync(join(profileDir, 'SingletonLock')) ||
    existsSync(join(profileDir, 'SingletonSocket')) ||
    existsSync(join(profileDir, 'SingletonCookie'))
  )
}

function hasPersistentProfileCookies(profileDir: string): boolean {
  return (
    existsSync(join(profileDir, 'Default', 'Network', 'Cookies')) ||
    existsSync(join(profileDir, 'Default', 'Cookies'))
  )
}

async function waitForProfileUnlock(profileDir: string, maxWaitMs = 4000): Promise<void> {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    if (!isProfileLocked(profileDir)) break
    await sleep(200)
  }
  await sleep(300)
}

async function cleanupProfileDir(profileDir: string): Promise<void> {
  try {
    await rm(profileDir, { recursive: true, force: true })
  } catch {
    // 忽略目录被占用（EBUSY/EPERM）等情况，下次启动时由 sweepStaleProfiles 清理
  }
}

async function sweepStaleProfiles(authRoot: string, keepDirName: string): Promise<void> {
  try {
    const entries = await readdir(authRoot, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === keepDirName || entry.name.endsWith('-persistent')) {
        continue
      }
      const target = join(authRoot, entry.name)
      if (isProfileLocked(target)) continue
      await cleanupProfileDir(target)
    }
  } catch {
    // 忽略根目录读取异常
  }
}

async function findProfileProcessPids(profileDir: string): Promise<number[]> {
  if (!profileDir) return []
  try {
    if (process.platform === 'win32') {
      const psScript = [
        '$target = $env:MULTIDECK_AUTH_PROFILE_DIR',
        'if (-not $target) { exit 0 }',
        'Get-CimInstance Win32_Process | Where-Object {',
        '  $_.CommandLine -and $_.CommandLine.IndexOf($target, [System.StringComparison]::OrdinalIgnoreCase) -ge 0',
        '} | Select-Object -ExpandProperty ProcessId'
      ].join('; ')
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        {
          env: { ...process.env, MULTIDECK_AUTH_PROFILE_DIR: profileDir },
          timeout: 4500,
          windowsHide: true
        }
      )
      return stdout
        .split(/\r?\n/)
        .map((line) => Number.parseInt(line.trim(), 10))
        .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid)
    }

    const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,args='], { timeout: 4000 })
    const pids: number[] = []
    for (const line of stdout.split('\n')) {
      if (!line.includes(profileDir)) continue
      const match = line.trim().match(/^(\d+)\s+/)
      if (!match) continue
      const pid = Number.parseInt(match[1], 10)
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        pids.push(pid)
      }
    }
    return pids
  } catch {
    return []
  }
}

async function closeProfileProcesses(profileDir: string, force: boolean): Promise<number> {
  const pids = await findProfileProcessPids(profileDir)
  if (pids.length === 0) return 0

  let signaled = 0
  for (const pid of pids) {
    if (process.platform === 'win32') {
      try {
        const args = force ? ['/PID', String(pid), '/F'] : ['/PID', String(pid)]
        await execFileAsync('taskkill', args, { timeout: 3000, windowsHide: true })
        signaled += 1
      } catch {
        // 进程可能已退出
      }
    } else {
      try {
        process.kill(pid, force ? 'SIGKILL' : 'SIGTERM')
        signaled += 1
      } catch {
        // 忽略已退出进程
      }
    }
  }
  return signaled
}

async function removeStaleLockFiles(profileDir: string): Promise<void> {
  for (const name of ['lockfile', 'SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try {
      await rm(join(profileDir, name), { force: true })
    } catch {
      // 忽略删除失败
    }
  }
}

async function ensureProfileUnlocked(profileDir: string, allowForce = true): Promise<boolean> {
  if (!isProfileLocked(profileDir)) return true

  await closeProfileProcesses(profileDir, false)
  await waitForProfileUnlock(profileDir, 3000)
  if (!isProfileLocked(profileDir)) return true

  const remainingPids = await findProfileProcessPids(profileDir)
  if (remainingPids.length === 0) {
    await removeStaleLockFiles(profileDir)
    return !isProfileLocked(profileDir)
  }

  if (allowForce) {
    await closeProfileProcesses(profileDir, true)
    await waitForProfileUnlock(profileDir, 2000)
    if (isProfileLocked(profileDir)) {
      const afterForcePids = await findProfileProcessPids(profileDir)
      if (afterForcePids.length === 0) {
        await removeStaleLockFiles(profileDir)
      }
    }
  }

  return !isProfileLocked(profileDir)
}

function requestGracefulClose(child: ChildProcess | null): void {
  if (!child || child.killed || child.exitCode !== null || child.pid === undefined) return
  if (process.platform === 'win32') {
    // Windows 下不使用 /F：发送标准 WM_CLOSE 信号让浏览器正常落盘 SQLite Cookie
    execFile('taskkill', ['/PID', String(child.pid)], () => {})
  } else {
    try {
      child.kill('SIGTERM')
    } catch {
      // 忽略已退出进程
    }
  }
}

function getGlobalWebSocketCtor(): GlobalWebSocketCtor {
  const wsCtor = (globalThis as { WebSocket?: GlobalWebSocketCtor }).WebSocket
  if (typeof wsCtor !== 'function') {
    throw new Error('当前运行时缺少全局 WebSocket 实现')
  }
  return wsCtor
}

async function readCookiesViaCdp(wsUrl: string): Promise<unknown[]> {
  const WebSocketCtor = getGlobalWebSocketCtor()
  return await new Promise<unknown[]>((resolve, reject) => {
    const ws = new WebSocketCtor(wsUrl)
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        ws.close()
      } catch {
        // ignore
      }
      reject(new Error('读取浏览器 Cookie 超时'))
    }, 8000)

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' }))
    })

    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { id?: number; result?: { cookies?: unknown[] } }
        if (msg.id === 1 && !settled) {
          settled = true
          clearTimeout(timer)
          const cookies = Array.isArray(msg.result?.cookies) ? msg.result.cookies : []
          try {
            ws.send(JSON.stringify({ id: 2, method: 'Browser.close' }))
          } catch {
            // ignore
          }
          setTimeout(() => {
            try {
              ws.close()
            } catch {
              // ignore
            }
          }, 150)
          resolve(cookies)
        }
      } catch {
        // 忽略非 JSON 消息
      }
    })

    ws.addEventListener('error', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws.close()
      } catch {
        // ignore
      }
      reject(new Error('连接浏览器 CDP 失败'))
    })
  })
}

async function setCookiesViaCdp(wsUrl: string, cookies: Record<string, unknown>[]): Promise<void> {
  const WebSocketCtor = getGlobalWebSocketCtor()
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocketCtor(wsUrl)
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        ws.close()
      } catch {
        // ignore
      }
      reject(new Error('写入浏览器预置 Cookie 超时'))
    }, 8000)

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id: 1, method: 'Storage.setCookies', params: { cookies } }))
    })

    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { id?: number; error?: { message?: string } }
        if (msg.id === 1 && !settled) {
          settled = true
          clearTimeout(timer)
          try {
            ws.send(JSON.stringify({ id: 2, method: 'Browser.close' }))
          } catch {
            // ignore
          }
          setTimeout(() => {
            try {
              ws.close()
            } catch {
              // ignore
            }
          }, 150)
          if (msg.error?.message) {
            reject(new Error(msg.error.message))
          } else {
            resolve()
          }
        }
      } catch {
        // 忽略非 JSON 消息
      }
    })

    ws.addEventListener('error', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        ws.close()
      } catch {
        // ignore
      }
      reject(new Error('连接浏览器 CDP 预置 Cookie 失败'))
    })
  })
}

export class ExternalBrowserAuthService {
  private static readonly POST_SYNC_COOLDOWN_MS = 30_000

  private status: ExternalAuthStatus = { phase: 'idle', updatedAt: Date.now() }
  private stage1Child: ChildProcess | null = null
  private stage2Child: ChildProcess | null = null
  private activeProfileDir: string | null = null
  private cancelled = false
  private postSyncSuppressUntil = 0
  private autoResetTimer: ReturnType<typeof setTimeout> | null = null
  private finishHintTimer: ReturnType<typeof setTimeout> | null = null
  private lockPollTimer: ReturnType<typeof setInterval> | null = null
  private dismissedWcIds = new Map<number, number>()

  public getStatus(): ExternalAuthStatus {
    return { ...this.status }
  }

  public canAutoTrigger(wcId: number): boolean {
    if (
      this.status.phase === 'waiting_browser' ||
      this.status.phase === 'extracting' ||
      this.status.phase === 'success'
    ) {
      return false
    }
    if (Date.now() < this.postSyncSuppressUntil) {
      return false
    }
    if (!detectSystemBrowser()) {
      return false
    }
    if (this.dismissedWcIds.has(wcId)) {
      return false
    }
    return true
  }

  public clearDismissedWebContents(wcId: number): void {
    this.dismissedWcIds.delete(wcId)
  }

  private clearTimers(): void {
    if (this.autoResetTimer) {
      clearTimeout(this.autoResetTimer)
      this.autoResetTimer = null
    }
    if (this.finishHintTimer) {
      clearTimeout(this.finishHintTimer)
      this.finishHintTimer = null
    }
    if (this.lockPollTimer) {
      clearInterval(this.lockPollTimer)
      this.lockPollTimer = null
    }
  }

  private setStatus(next: Omit<ExternalAuthStatus, 'updatedAt'>): ExternalAuthStatus {
    this.status = {
      ...next,
      updatedAt: Date.now()
    }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send('session:external-auth-status', this.status)
      }
    }
    return this.getStatus()
  }

  public async start(
    req?: ExternalGoogleLoginRequest
  ): Promise<{ success: boolean; data?: ExternalAuthStatus; error?: string }> {
    if (this.status.phase === 'waiting_browser' || this.status.phase === 'extracting') {
      return { success: true, data: this.getStatus() }
    }

    const browser = detectSystemBrowser()
    if (!browser) {
      const error = '未检测到本机 Chrome 或 Edge 浏览器，请改用设置中的手动导入 Cookie'
      const data = this.setStatus({
        phase: 'error',
        targetWcId: req?.targetWcId,
        message: error
      })
      return { success: false, data, error }
    }

    this.clearTimers()
    if (req?.targetWcId !== undefined) {
      this.dismissedWcIds.delete(req.targetWcId)
    }

    const authRoot = join(app.getPath('userData'), 'auth-browser-profile')
    const dirName = `${browser.name.toLowerCase()}-persistent`
    const profileDir = join(authRoot, dirName)
    mkdirSync(profileDir, { recursive: true })
    void sweepStaleProfiles(authRoot, dirName)

    const resolved = resolveLaunchAndReturnUrls(
      req?.targetUrl,
      req?.fallbackReturnUrl,
      req?.addAccount
    )
    const { returnUrl, extraDomains, isGoogleTargetProduct } = resolved

    this.cancelled = false

    const alreadySignedIn = resolved.isAddAccount ? await hasGoogleLoginCookie() : false
    const launchUrl =
      resolved.isAddAccount && !alreadySignedIn
        ? `${SERVICE_LOGIN_PREFIX}${encodeURIComponent(
            isGoogleTargetProduct ? returnUrl : DEFAULT_THIRD_PARTY_GOOGLE_RETURN_URL
          )}`
        : resolved.launchUrl

    const unlocked = await ensureProfileUnlocked(profileDir, true)
    if (!unlocked) {
      const error = `已有 ${browser.name} 登录窗口正在运行，请先关闭该窗口后再重试`
      const data = this.setStatus({
        phase: 'error',
        browserName: browser.name,
        targetWcId: req?.targetWcId,
        targetUrl: launchUrl,
        message: error
      })
      return { success: false, data, error }
    }

    if (alreadySignedIn && !hasPersistentProfileCookies(profileDir)) {
      this.setStatus({
        phase: 'extracting',
        browserName: browser.name,
        targetWcId: req?.targetWcId,
        targetUrl: launchUrl,
        message: '正在同步当前账号到独立浏览器以便添加新账号…'
      })
      try {
        const seedCookies = await exportGoogleCookiesForCdp()
        if (seedCookies.length > 0 && !this.cancelled) {
          await this.seedStage0Cookies(browser, profileDir, seedCookies)
        }
      } catch (seedErr) {
        console.warn(
          '[ExternalAuth] Stage 0 seed failed, continuing without seed:',
          seedErr instanceof Error ? seedErr.message : String(seedErr)
        )
      }
      if (this.cancelled) {
        this.setStatus({ phase: 'idle' })
        return { success: true, data: this.getStatus() }
      }
      const unlockedAfterSeed = await ensureProfileUnlocked(profileDir, true)
      if (!unlockedAfterSeed) {
        const error = `无法释放 ${browser.name} 预置会话锁定，请重试`
        const data = this.setStatus({
          phase: 'error',
          browserName: browser.name,
          targetWcId: req?.targetWcId,
          targetUrl: launchUrl,
          message: error
        })
        return { success: false, data, error }
      }
    }

    const stage1StartedAt = Date.now()
    let child: ChildProcess
    try {
      child = spawn(
        browser.executablePath,
        [
          `--user-data-dir=${profileDir}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-background-mode',
          '--disable-background-networking',
          '--no-service-autorun',
          '--new-window',
          launchUrl
        ],
        { stdio: 'ignore' }
      )
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      const data = this.setStatus({
        phase: 'error',
        browserName: browser.name,
        targetWcId: req?.targetWcId,
        targetUrl: launchUrl,
        message: `启动 ${browser.name} 失败：${error}`
      })
      return { success: false, data, error }
    }

    this.stage1Child = child
    this.activeProfileDir = profileDir
    const currentWcId = req?.targetWcId
    const resumeOAuthUrl = req?.resumeOAuthUrl

    const data = this.setStatus({
      phase: 'waiting_browser',
      browserName: browser.name,
      targetWcId: currentWcId,
      targetUrl: launchUrl
    })

    child.once('error', (err) => {
      if (this.stage1Child === child) {
        this.stage1Child = null
      }
      if (this.activeProfileDir === profileDir) {
        this.activeProfileDir = null
      }
      this.clearTimers()
      if (this.cancelled) return
      this.setStatus({
        phase: 'error',
        browserName: browser.name,
        targetWcId: currentWcId,
        targetUrl: launchUrl,
        message: `启动 ${browser.name} 失败：${err.message}`
      })
    })

    child.once('exit', () => {
      if (this.stage1Child === child) {
        this.stage1Child = null
      }
      if (this.finishHintTimer) {
        clearTimeout(this.finishHintTimer)
        this.finishHintTimer = null
      }
      if (this.cancelled) {
        if (this.activeProfileDir === profileDir) {
          this.activeProfileDir = null
        }
        this.setStatus({ phase: 'idle' })
        return
      }

      if (Date.now() - stage1StartedAt < 1500 && isProfileLocked(profileDir)) {
        this.setStatus({
          phase: 'waiting_browser',
          browserName: browser.name,
          targetWcId: currentWcId,
          targetUrl: launchUrl,
          message: '检测到已打开的登录浏览器窗口，请在其中完成登录后关闭该窗口'
        })
        if (this.lockPollTimer) {
          clearInterval(this.lockPollTimer)
        }
        this.lockPollTimer = setInterval(() => {
          if (this.cancelled) {
            if (this.lockPollTimer) {
              clearInterval(this.lockPollTimer)
              this.lockPollTimer = null
            }
            return
          }
          if (!isProfileLocked(profileDir)) {
            if (this.lockPollTimer) {
              clearInterval(this.lockPollTimer)
              this.lockPollTimer = null
            }
            void this.extractAndImport(
              browser,
              profileDir,
              extraDomains,
              currentWcId,
              returnUrl,
              launchUrl,
              isGoogleTargetProduct,
              resumeOAuthUrl
            )
          }
        }, 500)
        return
      }

      void this.extractAndImport(
        browser,
        profileDir,
        extraDomains,
        currentWcId,
        returnUrl,
        launchUrl,
        isGoogleTargetProduct,
        resumeOAuthUrl
      )
    })

    return { success: true, data }
  }

  public finish(): { success: boolean; data?: ExternalAuthStatus; error?: string } {
    if (this.status.phase !== 'waiting_browser') {
      return { success: true, data: this.getStatus() }
    }

    if (this.stage1Child) {
      requestGracefulClose(this.stage1Child)
    } else if (this.activeProfileDir) {
      void closeProfileProcesses(this.activeProfileDir, false)
    } else {
      return { success: true, data: this.getStatus() }
    }

    if (this.finishHintTimer) {
      clearTimeout(this.finishHintTimer)
    }
    this.finishHintTimer = setTimeout(() => {
      this.finishHintTimer = null
      if (this.status.phase === 'waiting_browser') {
        this.setStatus({
          ...this.status,
          message: '请手动关闭弹出的浏览器窗口，关闭后将自动提取并同步登录态'
        })
      }
    }, 3000)

    return { success: true, data: this.getStatus() }
  }

  public cancel(): { success: boolean; data: ExternalAuthStatus } {
    this.cancelled = true
    this.clearTimers()
    if (this.status.targetWcId !== undefined) {
      this.dismissedWcIds.set(this.status.targetWcId, Date.now())
    }
    if (this.stage1Child) {
      requestGracefulClose(this.stage1Child)
    } else if (this.activeProfileDir) {
      void closeProfileProcesses(this.activeProfileDir, false)
    }
    this.activeProfileDir = null
    if (this.stage2Child && !this.stage2Child.killed) {
      try {
        this.stage2Child.kill()
      } catch {
        // ignore
      }
      this.stage2Child = null
    }
    const data = this.setStatus({ phase: 'idle' })
    return { success: true, data }
  }

  public async resetPersistentProfiles(): Promise<void> {
    this.cancel()
    const authRoot = join(app.getPath('userData'), 'auth-browser-profile')
    try {
      const entries = await readdir(authRoot, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const target = join(authRoot, entry.name)
        await ensureProfileUnlocked(target, true)
        await cleanupProfileDir(target)
      }
    } catch {
      // 忽略目录不存在或读取异常
    }
  }

  private async seedStage0Cookies(
    browser: DetectedSystemBrowser,
    profileDir: string,
    cookies: Record<string, unknown>[]
  ): Promise<void> {
    const port = await allocateFreePort()
    const child = spawn(
      browser.executablePath,
      [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-mode',
        '--disable-background-networking',
        '--no-service-autorun',
        'about:blank'
      ],
      { stdio: 'ignore' }
    )
    this.stage2Child = child

    try {
      let wsUrl: string | null = null
      for (let i = 0; i < 40; i += 1) {
        if (this.cancelled || child.exitCode !== null) break
        await sleep(200)
        try {
          const res = await fetch(`http://127.0.0.1:${port}/json/version`)
          if (res.ok) {
            const info = (await res.json()) as { webSocketDebuggerUrl?: string }
            if (info.webSocketDebuggerUrl) {
              wsUrl = info.webSocketDebuggerUrl
              break
            }
          }
        } catch {
          // 端口尚未就绪
        }
      }

      if (!wsUrl) {
        throw new Error(`未能启动 ${browser.name} 预置会话`)
      }

      await setCookiesViaCdp(wsUrl, cookies)
    } finally {
      if (child.exitCode === null && !child.killed) {
        await Promise.race([
          new Promise<void>((resolve) => child.once('exit', () => resolve())),
          sleep(2000)
        ])
        if (child.exitCode === null && !child.killed) {
          try {
            child.kill()
          } catch {
            // ignore
          }
        }
      }
      if (this.stage2Child === child) {
        this.stage2Child = null
      }
      await waitForProfileUnlock(profileDir)
    }
  }

  private async runStage2CdpRead(
    browser: DetectedSystemBrowser,
    profileDir: string
  ): Promise<unknown[]> {
    const port = await allocateFreePort()
    const child = spawn(
      browser.executablePath,
      [
        '--headless=new',
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-mode',
        '--disable-background-networking',
        '--no-service-autorun',
        'about:blank'
      ],
      { stdio: 'ignore' }
    )
    this.stage2Child = child

    try {
      let wsUrl: string | null = null
      for (let i = 0; i < 40; i += 1) {
        if (this.cancelled || child.exitCode !== null) break
        await sleep(200)
        try {
          const res = await fetch(`http://127.0.0.1:${port}/json/version`)
          if (res.ok) {
            const info = (await res.json()) as { webSocketDebuggerUrl?: string }
            if (info.webSocketDebuggerUrl) {
              wsUrl = info.webSocketDebuggerUrl
              break
            }
          }
        } catch {
          // 端口尚未就绪
        }
      }

      if (!wsUrl) {
        throw new Error(`未能从 ${browser.name} 读取本地调试会话（可能浏览器进程尚未完全退出）`)
      }

      return await readCookiesViaCdp(wsUrl)
    } finally {
      if (child.exitCode === null && !child.killed) {
        await Promise.race([
          new Promise<void>((resolve) => child.once('exit', () => resolve())),
          sleep(2000)
        ])
        if (child.exitCode === null && !child.killed) {
          try {
            child.kill()
          } catch {
            // ignore
          }
        }
      }
      if (this.stage2Child === child) {
        this.stage2Child = null
      }
    }
  }

  private async extractAndImport(
    browser: DetectedSystemBrowser,
    profileDir: string,
    extraDomains: string[],
    targetWcId: number | undefined,
    returnUrl: string,
    launchUrl: string,
    isGoogleTargetProduct: boolean,
    resumeOAuthUrl?: string
  ): Promise<void> {
    this.setStatus({
      phase: 'extracting',
      browserName: browser.name,
      targetWcId,
      targetUrl: launchUrl
    })

    try {
      await waitForProfileUnlock(profileDir, 4500)
      if (!this.cancelled && isProfileLocked(profileDir)) {
        await ensureProfileUnlocked(profileDir, true)
      }
      if (this.cancelled) return

      let rawCookies: unknown[]
      try {
        rawCookies = await this.runStage2CdpRead(browser, profileDir)
      } catch (firstErr) {
        if (this.cancelled) return
        await sleep(800)
        if (this.cancelled) return
        try {
          rawCookies = await this.runStage2CdpRead(browser, profileDir)
        } catch {
          throw firstErr
        }
      }

      if (this.cancelled) return

      const filteredCookies = rawCookies.filter((item) => {
        if (!item || typeof item !== 'object') return false
        const domain = (item as { domain?: unknown }).domain
        if (typeof domain !== 'string' || !domain.trim()) return false
        if (isGoogleCookieDomain(domain)) return true
        const cleanHost = domain.trim().replace(/^\.+/, '').toLowerCase()
        return extraDomains.some((d) => cleanHost === d || cleanHost.endsWith(`.${d}`))
      })

      const chromeHasGoogleAuth = hasGoogleAuthCookieInRawItems(filteredCookies)
      const hasExtraDomainCookies =
        extraDomains.length > 0 &&
        filteredCookies.some((item) => {
          const obj = item as { domain?: unknown; name?: unknown; value?: unknown }
          const domain = typeof obj.domain === 'string' ? obj.domain.trim().replace(/^\.+/, '').toLowerCase() : ''
          const name = typeof obj.name === 'string' ? obj.name.trim() : ''
          const value = typeof obj.value === 'string' ? obj.value : ''
          return Boolean(
            name &&
              value &&
              extraDomains.some((d) => domain === d || domain.endsWith(`.${d}`))
          )
        })

      console.log('[ExternalAuth] Stage 2 extracted:', {
        total: rawCookies.length,
        matched: filteredCookies.length,
        chromeHasGoogleAuth,
        extraDomains
      })

      if (!chromeHasGoogleAuth && !hasExtraDomainCookies) {
        if (targetWcId !== undefined) {
          this.dismissedWcIds.set(targetWcId, Date.now())
        }
        this.setStatus({
          phase: 'error',
          browserName: browser.name,
          targetWcId,
          targetUrl: launchUrl,
          message: '未在系统浏览器中检测到新的 Google 登录凭证，请确认已在浏览器中完成登录并进入 Gemini 页面后再关闭窗口'
        })
        return
      }

      this.postSyncSuppressUntil = Date.now() + ExternalBrowserAuthService.POST_SYNC_COOLDOWN_MS

      const cleared = chromeHasGoogleAuth ? await clearGoogleAuthCookiesOnly() : 0

      const openerWc =
        targetWcId !== undefined
          ? (() => {
              const wc = webContents.fromId(targetWcId)
              return wc && !wc.isDestroyed() ? wc : undefined
            })()
          : undefined

      const result = await importCookieObjects(filteredCookies, {
        preferredUrl: returnUrl,
        openerWc,
        extraReloadDomains: isGoogleTargetProduct ? ['google.com', ...extraDomains] : [],
        resumeUrl: !isGoogleTargetProduct ? resumeOAuthUrl : undefined
      })

      console.log('[ExternalAuth] Synced cookies:', {
        cleared,
        imported: result.imported,
        skipped: result.skipped,
        failed: result.failed,
        reloadedWebviews: result.reloadedWebviews
      })

      if (result.imported > 0) {
        if (isGoogleTargetProduct) {
          try {
            if (new URL(returnUrl).hostname.toLowerCase() === 'gemini.google.com') {
              for (const win of BrowserWindow.getAllWindows()) {
                if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
                  win.webContents.send('gemini-account-switched', returnUrl)
                }
              }
            }
          } catch {
            // ignore
          }
        }

        const successMessage = !isGoogleTargetProduct
          ? resumeOAuthUrl
            ? 'Google 账号已同步，正在继续登录…'
            : 'Google 账号已同步，请再次点击「使用 Google 登录」直接复用'
          : `已导入 ${result.imported} 条 Cookie，正在刷新页面`

        this.setStatus({
          phase: 'success',
          browserName: browser.name,
          targetWcId,
          targetUrl: launchUrl,
          importedCount: result.imported,
          reloadedWebviews: result.reloadedWebviews,
          message: successMessage
        })

        this.autoResetTimer = setTimeout(() => {
          this.autoResetTimer = null
          if (this.status.phase === 'success') {
            this.setStatus({ phase: 'idle' })
          }
        }, 2000)
        return
      }

      if (targetWcId !== undefined) {
        this.dismissedWcIds.set(targetWcId, Date.now())
      }
      this.setStatus({
        phase: 'error',
        browserName: browser.name,
        targetWcId,
        targetUrl: launchUrl,
        message: '未能写入有效的登录 Cookie，请重试或改用手动导入 Cookie'
      })
    } catch (err) {
      if (this.cancelled) return
      if (targetWcId !== undefined) {
        this.dismissedWcIds.set(targetWcId, Date.now())
      }
      this.setStatus({
        phase: 'error',
        browserName: browser.name,
        targetWcId,
        targetUrl: launchUrl,
        message: err instanceof Error ? err.message : String(err)
      })
    } finally {
      if (this.activeProfileDir === profileDir) {
        this.activeProfileDir = null
      }
    }
  }

  public dispose(): void {
    this.clearTimers()
    this.activeProfileDir = null
    if (this.stage2Child && !this.stage2Child.killed) {
      try {
        this.stage2Child.kill()
      } catch {
        // ignore
      }
      this.stage2Child = null
    }
  }
}

export const externalBrowserAuthService = new ExternalBrowserAuthService()
