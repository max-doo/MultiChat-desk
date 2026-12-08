import { randomUUID } from 'crypto'
import { existsSync, statSync } from 'fs'
import { homedir, userInfo } from 'os'
import { join } from 'path'
import { execFile, execFileSync } from 'child_process'
import { app, webContents } from 'electron'
import type { IPty } from 'node-pty'
import { enumerateWindowsProcessTable } from './winProcessTable'
import type {
  TerminalCreateOptions,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalProcessNode,
  TerminalSessionInfo,
  TerminalShellId
} from '../../shared/types/terminal'

/**
 * 交互式终端服务：基于 node-pty（Windows 走 ConPTY）拉起真实伪终端会话。
 *
 * 与 Agent 的 ShellTool 不同，这是给用户直接操作的 TTY——命令不经权限引擎，
 * 用户本人即权限主体（同系统终端语义）。会话绑定创建它的 webContents，
 * 窗口/渲染进程销毁时自动回收，应用退出时统一清理。
 *
 * kill 语义是杀进程树：Windows 先经 winProcessTable 内核枚举（进程内毫秒级）
 * 解析出全部子孙，再逐一直接 TerminateProcess（process.kill），最后 pty.kill()
 * 收尾 shell 本体——全程进程内同步完成，无 taskkill 子进程开销（实测单次
 * ~200-750ms 且 execFileSync 会冻结主进程 event loop）；内核枚举失败的罕见
 * 场景回退 taskkill /T 同步调用（保证先于 pty.kill 的正确性优先）。POSIX 走
 * 进程组信号。覆盖范围限于 kill 时仍在 shell 父链下的进程——Start-Process
 * 等直接子孙可杀；start /b、wmic、计划任务等脱离父链重挂的进程不在回收
 * 范围（Windows 平台限制，完备杀树需 Job Object，未实现）。
 * PID 复用残余风险：shell OS 级已死、onExit 未派发的毫秒窗口内 kill 会对
 * 死 PID 执行 taskkill——找不到进程则静默失败；PID 被即刻复用的误杀概率
 * 极低，接受。
 * 渲染进程崩溃（非销毁）路径不触发回收——与 reload 重连语义自洽：
 * webContents id 跨 reload 稳定，会话可被重新接管；不重开的极端场景下
 * 会话存活至应用退出统一清理。
 *
 * 写入上限 256K chars，超出部分截断并返回 truncated 标记。注意控制台
 * cooked 输入层本身有单行长度上限（cmd 约 8K、PSReadLine 更短），单行
 * 超长粘贴在 shell 侧同样会被截断，这是平台限制而非服务层行为。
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

/**
 * POSIX 登录 shell 探测：GUI 启动的 mac 应用通常没有 SHELL 环境变量，
 * 优先用 os.userInfo() 读 passwd 数据库（macOS 默认 zsh），逐级回退。
 */
function posixLoginShell(): string {
  try {
    const shell = userInfo().shell
    if (shell && existsSync(shell)) return shell
  } catch {
    // userInfo 在异常环境可能抛错，继续走回退链
  }
  if (process.env.SHELL && existsSync(process.env.SHELL)) return process.env.SHELL
  const candidates = process.platform === 'darwin'
    ? ['/bin/zsh', '/bin/bash', '/bin/sh']
    : ['/bin/bash', '/bin/sh']
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return '/bin/sh'
}

function posixShellId(executable: string): TerminalShellId {
  const base = executable.split('/').pop() ?? ''
  if (base.startsWith('zsh')) return 'zsh'
  if (base.startsWith('sh')) return 'sh'
  return 'bash'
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

    // POSIX：显式请求按名解析；缺省用用户登录 shell（mac 默认 zsh）。
    // 统一以 -l 启动登录 shell，确保 .zprofile/.bash_profile 中的 PATH
    // （homebrew、nvm 等）在 GUI 启动的应用里也能拿到。
    if (requested === 'zsh') {
      return { executable: '/bin/zsh', args: options.args ?? ['-l'], shell: 'zsh' }
    }
    if (requested === 'bash') {
      return { executable: '/bin/bash', args: options.args ?? ['-l'], shell: 'bash' }
    }
    if (requested === 'sh') {
      return { executable: '/bin/sh', args: options.args ?? ['-l'], shell: 'sh' }
    }
    const loginShell = posixLoginShell()
    return { executable: loginShell, args: options.args ?? ['-l'], shell: posixShellId(loginShell) }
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
      // Windows 环境变量大小写不敏感：注入键归一化为大写，避免与 process.env.PATH
      // 在合并后的环境块中形成 path/PATH 重复键（行为未定义）；注入方显式取胜。
      const normalizedKey = process.platform === 'win32' ? key.toUpperCase() : key
      result[normalizedKey] = value.slice(0, MAX_ENV_VALUE_CHARS)
    }
    return Object.keys(result).length > 0 ? result : undefined
  }

  /**
   * 合并进程环境：Windows 下 process.env 中与注入键（已大写归一）冲突的键被剔除，
   * 保证最终环境块每个大小写不敏感键只出现一次。
   */
  private buildChildEnv(extraEnv: Record<string, string> | undefined): Record<string, string> {
    const base: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value !== 'string') continue
      base[key] = value
    }
    // 渲染层固定是 xterm：TERM 语义必须与真实渲染能力一致。
    // 宿主环境（开发终端/启动器）常带 TERM=dumb 或不带 TERM，直通会让
    // Codex 等 TUI 判定为非交互终端而降级/拒绝运行。未显式注入时强制纠正；
    // 显式注入（options.env.TERM）优先，合并逻辑天然覆盖。
    if (!base.TERM || base.TERM === 'dumb') {
      base.TERM = 'xterm-256color'
    }
    if (!base.COLORTERM) {
      base.COLORTERM = 'truecolor'
    }
    // GUI 启动的 mac/Linux 应用不带 locale 环境变量：bash 3.2 等老 shell 的
    // readline 在非 UTF-8 locale 下会把多字节输入的高位字节剥掉（中文变 ASCII
    // 乱码）。缺省时按系统 locale 合成 UTF-8 默认值；显式注入优先。
    if (process.platform !== 'win32' && !base.LANG && !base.LC_ALL && !base.LC_CTYPE) {
      const raw = app.getLocale() // 形如 zh-CN / en-US / en
      const parts = raw.split('-')
      const region = parts.length > 1 ? parts[parts.length - 1] : ''
      const locale = region.length === 2 ? `${parts[0]}_${region.toUpperCase()}` : 'en_US'
      base.LANG = `${locale}.UTF-8`
    }
    if (!extraEnv) return base
    if (process.platform === 'win32') {
      for (const injectedKey of Object.keys(extraEnv)) {
        for (const existingKey of Object.keys(base)) {
          if (existingKey !== injectedKey && existingKey.toUpperCase() === injectedKey) {
            delete base[existingKey]
          }
        }
      }
    }
    return { ...base, ...extraEnv }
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

    // resolveLaunch 含真实 await（首次 pwsh 探测走 execFile），owner 可能在此窗口期
    // 销毁而 destroyed 事件早于 listener 注册——spawn 前复查，防会话泄漏
    if (owner.isDestroyed()) throw new Error('owner webContents destroyed')

    const id = randomUUID()
    const proc = pty.spawn(launch.executable, launch.args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: this.buildChildEnv(extraEnv)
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

  /**
   * 归属校验：会话只允许被创建它的渲染进程操纵。
   * list 已按 sender 过滤，写路径不做校验就是矛盾设计。
   */
  private assertOwned(session: TerminalSession, callerWebContentsId: number): void {
    if (session.info.ownerWebContentsId !== callerWebContentsId) {
      throw new Error('terminal session not owned by caller')
    }
  }

  write(sessionId: string, data: string, callerWebContentsId: number): { written: number; truncated: boolean } {
    const session = this.getLiveSession(sessionId)
    this.assertOwned(session, callerWebContentsId)
    if (typeof data !== 'string' || data.length === 0) return { written: 0, truncated: false }
    const truncated = data.length > MAX_WRITE_CHARS
    const payload = truncated ? data.slice(0, MAX_WRITE_CHARS) : data
    // 粘贴大文本不分片，直接整写；超上限截断防止误操作卡死管道
    session.pty.write(payload)
    return { written: payload.length, truncated }
  }

  resize(sessionId: string, cols: number, rows: number, callerWebContentsId: number): void {
    const session = this.getLiveSession(sessionId)
    this.assertOwned(session, callerWebContentsId)
    const nextCols = clampInt(cols, session.info.cols, MIN_COLS, MAX_COLS)
    const nextRows = clampInt(rows, session.info.rows, MIN_ROWS, MAX_ROWS)
    if (nextCols === session.info.cols && nextRows === session.info.rows) return
    session.pty.resize(nextCols, nextRows)
    session.info.cols = nextCols
    session.info.rows = nextRows
  }

  kill(sessionId: string, callerWebContentsId?: number): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    if (callerWebContentsId !== undefined) {
      this.assertOwned(session, callerWebContentsId)
    }
    const wasExited = session.info.exited
    session.info.exited = true
    this.sessions.delete(sessionId)
    // 杀进程树（覆盖范围与平台限制见文件头注释）。taskkill 同步执行保证
    // 先于 pty.kill()——反过来 shell 已死时 /T 按 PID 找不到树，孙进程会漏杀。
    // wasExited 恒为 false（onExit 同 tick 删 map，kill 拿到 session 时进程
    // 必然未走退出回调），保留判断只为显式表达意图，不是有效防护。
    if (!wasExited) {
      this.killProcessTree(session.info.pid)
    }
    try {
      session.pty.kill()
    } catch {
      // 进程可能已退出——kill 是尽力而为
    }
  }

  private killProcessTree(pid: number): void {
    if (process.platform === 'win32') {
      // 主路径：内核枚举进程表（进程内毫秒级）→ BFS 收集子孙 → 逐一
      // process.kill（Windows 下即 TerminateProcess）。全部在枚举→杀进程
      // 之间无 await 的同步窗口内完成，快照内名单不受重挂影响。
      const table = enumerateWindowsProcessTable()
      if (table) {
        const childrenByPpid = new Map<number, number[]>()
        for (const row of table) {
          if (row.ppid <= 0) continue
          const list = childrenByPpid.get(row.ppid)
          if (list) list.push(row.pid)
          else childrenByPpid.set(row.ppid, [row.pid])
        }
        // BFS 顶向下：先杀浅层祖先。根（shell 本体）不在名单内，由 pty.kill() 收尾
        const descendants: number[] = []
        const queue = [...(childrenByPpid.get(pid) ?? [])]
        const seen = new Set<number>([pid])
        while (queue.length > 0) {
          const childPid = queue.shift() as number
          if (seen.has(childPid)) continue
          seen.add(childPid)
          descendants.push(childPid)
          for (const grandchild of childrenByPpid.get(childPid) ?? []) {
            if (!seen.has(grandchild)) queue.push(grandchild)
          }
        }
        for (const targetPid of descendants) {
          try {
            process.kill(targetPid)
          } catch {
            // 已退出（ESRCH）或权限不足（EPERM，如提权子进程）——尽力而为
          }
        }
        return
      }
      // 兜底：内核枚举不可用（ffi 加载失败等罕见场景）时回退 taskkill。
      // 必须同步——反过来 shell 已死时 /T 按 PID 找不到树，孙进程会漏杀；
      // 正确性优先于这 200-750ms 的主进程冻结。
      try {
        execFileSync('taskkill.exe', ['/T', '/F', '/PID', String(pid)], { timeout: 3000, stdio: 'ignore' })
      } catch {
        // 进程已退出或权限不足——pty.kill() 兜底
      }
      return
    }
    try {
      // node-pty 在 POSIX 使 shell 成为进程组组长，负 pid 信号覆盖整组
      process.kill(-pid, 'SIGTERM')
    } catch {
      // 组不存在或非组长——pty.kill() 兜底
    }
  }

  list(ownerWebContentsId?: number): TerminalSessionInfo[] {
    const all = [...this.sessions.values()].map((s) => ({ ...s.info }))
    if (ownerWebContentsId === undefined) return all
    return all.filter((info) => info.ownerWebContentsId === ownerWebContentsId)
  }

  /**
   * 命令可用性探测：按主进程 PATH 解析候选命令（与 PTY 子进程继承同一环境）。
   * 仅返回存在性，不返回路径——面板只需要"能否启动"这一个比特。
   * 全部探测并行执行，单次 ~100ms（where.exe 启动成本），结果不做缓存：
   * 面板打开菜单时才调用，频率天然受限；缓存反而引入 PATH 变更后的陈旧窗口。
   */
  async detectCommands(names: string[]): Promise<Record<string, boolean>> {
    const unique = [...new Set(names.filter((n) => typeof n === 'string' && /^[a-zA-Z0-9._-]+$/.test(n)))]
    if (process.platform !== 'win32') {
      const entries = await Promise.all(
        unique.map(async (name) => {
          const found = await new Promise<boolean>((resolve) => {
            execFile('/bin/sh', ['-c', `command -v ${name}`], { timeout: 3000 }, (err) => resolve(!err))
          })
          return [name, found] as const
        })
      )
      return Object.fromEntries(entries)
    }
    const entries = await Promise.all(
      unique.map(async (name) => {
        const found = await new Promise<boolean>((resolve) => {
          // where.exe 按 PATHEXT 匹配可执行扩展名（.exe/.cmd/.ps1 等），
          // 与 shell 的命令解析语义一致
          execFile('where.exe', [name], { timeout: 3000 }, (err, stdout) => {
            resolve(!err && stdout.trim().length > 0)
          })
        })
        return [name, found] as const
      })
    )
    return Object.fromEntries(entries)
  }

  /**
   * 进程树查询（terminal:getProcessTree）：按会话 shell pid 枚举全部子孙进程。
   *
   * 批量契约：多会话合并为单次系统查询——Windows 走 winProcessTable 内核枚举
   * （进程内毫秒级，无子进程冷启动成本；替代原 powershell+CIM 方案的 3-5s 阻塞），
   * JS 侧在内存中为全部会话建树，N 个会话也只付一次成本；POSIX 用 ps 一次全表同理。
   * Windows 内核枚举拿不到 commandLine（命令行在 PEB 内需逐进程读内存），恒为空串，
   * 确认框按进程名+PID 展示。
   *
   * 设计契约（dev-plan 终端关闭确认一节）：
   * - 深度不限（pnpm → node → vite 链常超 4 层），单会话数量上限 20 条展示；
   * - 空闲 shell 返回空数组，调用方据此直通不打扰；
   * - 已退出的会话返回空数组（陈旧 sessionId 天然兼容重启场景）；
   * - 查询失败整体降级为空表——「无进程直通」是安全方向（关闭确认是
   *   防误杀护栏而非拦截器，系统查询失败不应把终端关不死）。
   */
  async getProcessTrees(sessionIds: string[]): Promise<Record<string, TerminalProcessNode[]>> {
    const roots: Array<{ sessionId: string; pid: number }> = []
    for (const sessionId of sessionIds) {
      const session = this.sessions.get(sessionId)
      if (!session) continue
      roots.push({ sessionId, pid: session.info.pid })
    }
    const result: Record<string, TerminalProcessNode[]> = {}
    for (const { sessionId } of roots) {
      result[sessionId] = []
    }
    if (roots.length === 0) return result

    const table = await this.queryProcessTable()
    if (!table) return result

    // 内存建树：ppid → children 索引后按会话 BFS 收集子孙（排除 shell 自身）
    const childrenByPpid = new Map<number, TerminalProcessNode[]>()
    for (const proc of table) {
      if (proc.ppid <= 0) continue
      const list = childrenByPpid.get(proc.ppid)
      const node: TerminalProcessNode = { pid: proc.pid, name: proc.name, commandLine: proc.commandLine }
      if (list) list.push(node)
      else childrenByPpid.set(proc.ppid, [node])
    }
    const PER_SESSION_CAP = 20
    for (const { sessionId, pid } of roots) {
      const collected: TerminalProcessNode[] = []
      const queue = [...(childrenByPpid.get(pid) ?? [])]
      const seen = new Set<number>([pid])
      while (queue.length > 0 && collected.length < PER_SESSION_CAP) {
        const node = queue.shift() as TerminalProcessNode
        if (seen.has(node.pid)) continue
        seen.add(node.pid)
        collected.push(node)
        for (const child of childrenByPpid.get(node.pid) ?? []) {
          if (!seen.has(child.pid)) queue.push(child)
        }
      }
      result[sessionId] = collected
    }
    return result
  }

  /**
   * 单次系统全表查询。返回 null 表示查询失败（调用方整体降级为空表）。
   * Windows：内核 FFI 枚举，同步完成（微秒级），包装为 Promise 统一接口；
   * POSIX：ps -eo 三列解析（comm 无空格，args 取其余）。
   */
  private queryProcessTable(): Promise<Array<{ pid: number; ppid: number; name: string; commandLine: string }> | null> {
    if (process.platform === 'win32') {
      const table = enumerateWindowsProcessTable()
      if (!table) return Promise.resolve(null)
      return Promise.resolve(
        table.map((row) => ({ pid: row.pid, ppid: row.ppid, name: row.name, commandLine: '' }))
      )
    }
    return new Promise((resolve) => {
      execFile(
        'ps',
        ['-eo', 'pid=,ppid=,comm=,args='],
        { timeout: 5000, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => {
          if (err) {
            resolve(null)
            return
          }
          const rows: Array<{ pid: number; ppid: number; name: string; commandLine: string }> = []
          for (const line of stdout.split('\n')) {
            const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line)
            if (!match) continue
            rows.push({
              pid: Number(match[1]),
              ppid: Number(match[2]),
              name: match[3],
              commandLine: (match[4] ?? '').trim()
            })
          }
          resolve(rows)
        }
      )
    })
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

