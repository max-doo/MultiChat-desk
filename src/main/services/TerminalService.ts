import { randomUUID } from 'crypto'
import { existsSync, statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { execFile } from 'child_process'
import { webContents } from 'electron'
import type { IPty } from 'node-pty'
import type {
  TerminalCreateOptions,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalSessionInfo,
  TerminalShellId
} from '../../shared/types/terminal'

/**
 * 交互式终端服务：基于 node-pty（Windows 走 ConPTY）拉起真实伪终端会话。
 *
 * 与 Agent 的 ShellTool 不同，这是给用户直接操作的 TTY——命令不经权限引擎，
 * 用户本人即权限主体（同系统终端语义）。会话绑定创建它的 webContents，
 * 窗口/渲染进程销毁时自动回收，应用退出时统一清理，避免 powershell/conhost
 * 孤儿进程。
 */

const MIN_COLS = 2
const MAX_COLS = 500
const MIN_ROWS = 2
const MAX_ROWS = 200
const MAX_WRITE_CHARS = 256 * 1024
const MAX_ENV_ENTRIES = 200
const MAX_ENV_VALUE_CHARS = 32 * 1024

interface TerminalSession {
  info: TerminalSessionInfo
  pty: IPty
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback
  return Math.min(max, Math.max(min, num))
}

function windowsPowerShellPath(): string {
  return join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  )
}

function cmdPath(): string {
  return join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe')
}

let cachedPwshPath: string | null | undefined

/** 惰性探测 pwsh（PowerShell 7+）；一次会话只查一次 PATH。 */
async function detectPwsh(): Promise<string | null> {
  if (cachedPwshPath !== undefined) return cachedPwshPath
  cachedPwshPath = await new Promise<string | null>((resolve) => {
    execFile('where.exe', ['pwsh.exe'], { timeout: 3000 }, (err, stdout) => {
      if (err) {
        resolve(null)
        return
      }
      const first = stdout.split(/\r?\n/).find((line) => line.trim().length > 0)
      resolve(first ? first.trim() : null)
    })
  })
  return cachedPwshPath
}

interface ShellLaunch {
  executable: string
  args: string[]
  shell: TerminalShellId | null
}

export class TerminalService {
  private sessions = new Map<string, TerminalSession>()
  /** 已挂接 destroyed 回收监听的 webContents id，避免每个会话重复注册 */
  private wiredOwners = new Set<number>()
  private disposed = false

  private async resolveLaunch(options: TerminalCreateOptions): Promise<ShellLaunch> {
    if (typeof options.executable === 'string' && options.executable.trim().length > 0) {
      return {
        executable: options.executable.trim(),
        args: Array.isArray(options.args) ? options.args.filter((a) => typeof a === 'string') : [],
        shell: null
      }
    }

    const requested = options.shell
    const platform = process.platform

    if (platform === 'win32') {
      if (requested === 'cmd') {
        return { executable: cmdPath(), args: options.args ?? [], shell: 'cmd' }
      }
      if (requested === 'pwsh') {
        const pwsh = await detectPwsh()
        if (pwsh) return { executable: pwsh, args: options.args ?? ['-NoLogo'], shell: 'pwsh' }
        // 未安装 pwsh 时回退系统 powershell，而不是报错——调用方拿到的是可用终端
      }
      if (requested === 'bash') {
        // Windows 上 bash 通常意味着 git-bash / wsl 环境，用户应走 executable 显式指定；
        // 这里回退到 powershell 保持"总能拿到终端"的语义
      }
      return { executable: windowsPowerShellPath(), args: options.args ?? ['-NoLogo'], shell: 'powershell' }
    }

    // POSIX：bash 优先，缺省 sh
    if (requested === 'bash' || !requested) {
      return { executable: '/bin/bash', args: options.args ?? [], shell: 'bash' }
    }
    return { executable: '/bin/sh', args: options.args ?? [], shell: 'bash' }
  }

  private resolveCwd(cwd: unknown): string {
    if (typeof cwd === 'string' && cwd.trim().length > 0) {
      try {
        if (existsSync(cwd) && statSync(cwd).isDirectory()) return cwd
      } catch {
        // fallthrough — 目录不可访问时回退主目录
      }
    }
    return homedir()
  }

  private resolveEnv(env: unknown): Record<string, string> | undefined {
    if (!env || typeof env !== 'object' || Array.isArray(env)) return undefined
    const entries = Object.entries(env as Record<string, unknown>).slice(0, MAX_ENV_ENTRIES)
    const result: Record<string, string> = {}
    for (const [key, value] of entries) {
      if (typeof key !== 'string' || key.length === 0 || key.includes('=')) continue
      if (typeof value !== 'string') continue
      result[key] = value.slice(0, MAX_ENV_VALUE_CHARS)
    }
    return Object.keys(result).length > 0 ? result : undefined
  }

  async create(ownerWebContentsId: number, options: TerminalCreateOptions = {}): Promise<TerminalSessionInfo> {
    if (this.disposed) throw new Error('TerminalService disposed')
    const owner = webContents.fromId(ownerWebContentsId)
    if (!owner || owner.isDestroyed()) throw new Error('owner webContents unavailable')

    // node-pty 是 CJS + 预编译 N-API 二进制，静态 require 语义即可；
    // externalizeDeps 下保持运行时从 node_modules 加载 .node
    const pty = require('node-pty') as typeof import('node-pty')

    const launch = await this.resolveLaunch(options)
    const cwd = this.resolveCwd(options.cwd)
    const cols = clampInt(options.cols, 80, MIN_COLS, MAX_COLS)
    const rows = clampInt(options.rows, 24, MIN_ROWS, MAX_ROWS)
    const extraEnv = this.resolveEnv(options.env)

    const id = randomUUID()
    const proc = pty.spawn(launch.executable, launch.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: extraEnv ? { ...process.env, ...extraEnv } as Record<string, string> : undefined
    })

    const info: TerminalSessionInfo = {
      id,
      executable: launch.executable,
      shell: launch.shell,
      cwd,
      cols,
      rows,
      pid: proc.pid,
      ownerWebContentsId,
      exited: false,
      exitCode: null,
      createdAt: Date.now()
    }

    const session: TerminalSession = { info, pty: proc }
    this.sessions.set(id, session)

    proc.onData((data) => {
      if (owner.isDestroyed()) return
      const payload: TerminalDataEvent = { sessionId: id, data }
      owner.send('terminal:data', payload)
    })

    proc.onExit(({ exitCode, signal }) => {
      info.exited = true
      info.exitCode = exitCode
      this.sessions.delete(id)
      if (!owner.isDestroyed()) {
        const payload: TerminalExitEvent = { sessionId: id, exitCode, signal }
        owner.send('terminal:exit', payload)
      }
    })

    // 窗口/渲染进程销毁时回收其全部会话，防止 conhost/powershell 孤儿
    if (!this.wiredOwners.has(ownerWebContentsId)) {
      this.wiredOwners.add(ownerWebContentsId)
      owner.once('destroyed', () => {
        this.wiredOwners.delete(ownerWebContentsId)
        this.disposeOwnedBy(ownerWebContentsId)
      })
    }

    return { ...info }
  }

  private getLiveSession(sessionId: string): TerminalSession {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error(`terminal session not found: ${sessionId}`)
    return session
  }

  write(sessionId: string, data: string): void {
    if (typeof data !== 'string' || data.length === 0) return
    const session = this.getLiveSession(sessionId)
    // 粘贴大文本不分片，直接整写；超上限截断防止误操作卡死管道
    session.pty.write(data.slice(0, MAX_WRITE_CHARS))
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const session = this.getLiveSession(sessionId)
    const nextCols = clampInt(cols, session.info.cols, MIN_COLS, MAX_COLS)
    const nextRows = clampInt(rows, session.info.rows, MIN_ROWS, MAX_ROWS)
    if (nextCols === session.info.cols && nextRows === session.info.rows) return
    session.pty.resize(nextCols, nextRows)
    session.info.cols = nextCols
    session.info.rows = nextRows
  }

  kill(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.info.exited = true
    this.sessions.delete(sessionId)
    try {
      session.pty.kill()
    } catch {
      // 进程可能已退出——kill 是尽力而为
    }
  }

  list(ownerWebContentsId?: number): TerminalSessionInfo[] {
    const all = [...this.sessions.values()].map((s) => ({ ...s.info }))
    if (ownerWebContentsId === undefined) return all
    return all.filter((info) => info.ownerWebContentsId === ownerWebContentsId)
  }

  disposeOwnedBy(ownerWebContentsId: number): void {
    for (const session of [...this.sessions.values()]) {
      if (session.info.ownerWebContentsId === ownerWebContentsId) {
        this.kill(session.info.id)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    for (const session of [...this.sessions.values()]) {
      this.kill(session.info.id)
    }
  }
}

