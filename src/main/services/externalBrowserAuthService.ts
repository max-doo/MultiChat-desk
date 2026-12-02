import { app, BrowserWindow, webContents } from 'electron'
import { execFile, spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, mkdirSync } from 'fs'
import { readdir, rm } from 'fs/promises'
import * as net from 'net'
import { join } from 'path'
import type { ExternalAuthStatus, ExternalGoogleLoginRequest } from '../../shared/types/sessionCookies'
import {
  clearGoogleAuthCookiesOnly,
  exportGoogleCookiesForCdp,
  extractBaseDomain,
  hasGoogleAuthCookieInRawItems,
  hasGoogleLoginCookie,
  importCookieObjects,
  isGoogleCookieDomain,
  unwrapSigninRedirectUrl
} from './sessionCookieService'

export interface DetectedSystemBrowser {
  executablePath: string
  name: 'Chrome' | 'Edge' | 'Chromium'
}

export interface LaunchAndReturnUrls {
  launchUrl: string
  returnUrl: string
  extraDomains: string[]
  isAddAccount: boolean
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
  const extraDomains: string[] = []
  try {
    const returnHost = new URL(returnUrl).hostname.toLowerCase()
    isGoogleTargetProduct = isGoogleCookieDomain(returnHost)
    if (!isGoogleTargetProduct) {
      const base = extractBaseDomain(returnHost)
      if (base) extraDomains.push(base)
    }
  } catch {
    // 忽略异常 URL
  }

  const googleEntryPrefix = isAddAccount ? ADD_SESSION_PREFIX : SERVICE_LOGIN_PREFIX
  let launchUrl = `${googleEntryPrefix}${encodeURIComponent(returnUrl)}`
  if (!isGoogleTargetProduct && parsedTarget && parsedTarget.hostname.toLowerCase() === 'accounts.google.com') {
    const lowerPath = parsedTarget.pathname.toLowerCase()
    const isRejected = lowerPath.includes('/rejected') || lowerPath.includes('/deniedsigninrejected')
    if (!isRejected) {
      launchUrl = parsedTarget.href
    }
  }

  return { launchUrl, returnUrl, extraDomains, isAddAccount }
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
  return existsSync(join(profileDir, 'lockfile')) || existsSync(join(profileDir, 'SingletonLock'))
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
      if (!entry.isDirectory() || entry.name === keepDirName) continue
      const target = join(authRoot, entry.name)
      if (isProfileLocked(target)) continue
      await cleanupProfileDir(target)
    }
  } catch {
    // 忽略根目录读取异常
  }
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
  private cancelled = false
  private postSyncSuppressUntil = 0
  private autoResetTimer: ReturnType<typeof setTimeout> | null = null
  private finishHintTimer: ReturnType<typeof setTimeout> | null = null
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
    const dirName = `${browser.name.toLowerCase()}-${Date.now()}-${randomUUID().slice(0, 8)}`
    const profileDir = join(authRoot, dirName)
    mkdirSync(profileDir, { recursive: true })
    void sweepStaleProfiles(authRoot, dirName)

    const resolved = resolveLaunchAndReturnUrls(
      req?.targetUrl,
      req?.fallbackReturnUrl,
      req?.addAccount
    )
    const { returnUrl, extraDomains } = resolved

    this.cancelled = false

    const alreadySignedIn = resolved.isAddAccount ? await hasGoogleLoginCookie() : false
    const launchUrl =
      resolved.isAddAccount && !alreadySignedIn
        ? `${SERVICE_LOGIN_PREFIX}${encodeURIComponent(returnUrl)}`
        : resolved.launchUrl

    if (alreadySignedIn) {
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
        setTimeout(() => {
          void cleanupProfileDir(profileDir)
        }, 1000)
        this.setStatus({ phase: 'idle' })
        return { success: true, data: this.getStatus() }
      }
    }

    let child: ChildProcess
    try {
      child = spawn(
        browser.executablePath,
        [
          `--user-data-dir=${profileDir}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-background-mode',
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
    const currentWcId = req?.targetWcId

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
        setTimeout(() => {
          void cleanupProfileDir(profileDir)
        }, 1500)
        this.setStatus({ phase: 'idle' })
        return
      }
      void this.extractAndImport(browser, profileDir, extraDomains, currentWcId, returnUrl, launchUrl)
    })

    return { success: true, data }
  }

  public finish(): { success: boolean; data?: ExternalAuthStatus; error?: string } {
    if (this.status.phase !== 'waiting_browser' || !this.stage1Child) {
      return { success: true, data: this.getStatus() }
    }

    requestGracefulClose(this.stage1Child)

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
    }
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
    launchUrl: string
  ): Promise<void> {
    this.setStatus({
      phase: 'extracting',
      browserName: browser.name,
      targetWcId,
      targetUrl: launchUrl
    })

    try {
      await waitForProfileUnlock(profileDir)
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
        extraReloadDomains: ['google.com', ...extraDomains]
      })

      console.log('[ExternalAuth] Synced cookies:', {
        cleared,
        imported: result.imported,
        skipped: result.skipped,
        failed: result.failed,
        reloadedWebviews: result.reloadedWebviews
      })

      if (result.imported > 0) {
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

        this.setStatus({
          phase: 'success',
          browserName: browser.name,
          targetWcId,
          targetUrl: launchUrl,
          importedCount: result.imported,
          reloadedWebviews: result.reloadedWebviews,
          message: `已导入 ${result.imported} 条 Cookie，正在刷新页面`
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
      setTimeout(() => {
        void cleanupProfileDir(profileDir)
      }, 1000)
    }
  }

  public dispose(): void {
    this.clearTimers()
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
