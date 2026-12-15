import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import type { AstParseResult } from './commandAnalyzer/powershellAstHelper'
import type { BashParsedSegment, BashVerdict } from './commandAnalyzer/bashAnalyzer'

/** 调度提示与安全判断分离。只接收可定位的写目标，不把普通参数当作文件。 */
export interface ShellWrites {
  files: string[]
  gitDirs: string[]
  complete?: boolean
}

function literal(value?: string | null): value is string {
  return !!value && !/[$*?\x60[\]{}]|__SUB\d+__/.test(value)
}

function gitTarget(args: string[]): string {
  let dir = '.'
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '-C' && literal(args[i + 1])) dir = resolveShellPath(dir, args[++i])
    else if (!args[i].startsWith('-')) break
  }
  return dir
}

export function powerShellWrites(parsed: AstParseResult): ShellWrites {
  const files: string[] = []
  const gitDirs: string[] = []
  let dir = '.'
  let complete = parsed.status === 'ok'
  const add = (value?: string | null): void => {
    if (literal(value)) files.push(resolveShellPath(dir, value))
    else complete = false
  }
  for (const node of parsed.nodes) {
    if (node.type === 'FileRedirectionAst') add(node.locType === 'StringConstantExpressionAst' ? node.target : null)
    if (node.type !== 'CommandAst') continue
    const name = node.cmd?.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '')
    const args = node.elems?.slice(1) ?? []
    const value = (i: number): string | undefined =>
      args[i]?.argType === 'StringConstantExpressionAst' ? args[i].val ?? undefined : undefined
    if (name === 'git') {
      gitDirs.push(resolveShellPath(dir, gitTarget(args.map(a => a.kind === 'param' ? '-' + a.name : a.val ?? ''))))
    } else if (name === 'cd' || name === 'set-location') {
      const path = value(args[0]?.kind === 'param' ? 1 : 0)
      if (literal(path)) dir = resolveShellPath(dir, path)
      else complete = false
    } else if (name && /^(set-content|add-content|clear-content|out-file|export-csv|export-clixml|tee-object|sc|ac|clc|tee)$/.test(name)) {
      const flag = args.findIndex(a => a.kind === 'param' && /^(path|literalpath|filepath|pspath)$/i.test(a.name ?? ''))
      if (flag >= 0) add(args[flag].val != null ? value(flag) : value(flag + 1))
      else {
        let target: string | undefined
        for (let i = 0; i < args.length; i++) {
          if (args[i].kind !== 'param') {
            target = value(i)
            break
          }
          if (/^(value|encoding|inputobject|width|delimiter|stream)$/i.test(args[i].name ?? '') && args[i].val == null) i++
        }
        add(target)
      }
    }
  }
  return { files, gitDirs, complete }
}

function resolveShellPath(dir: string, path: string): string {
  if (/^(?:[a-z]:[\\/]|[\\/]|~[\\/])/i.test(path)) return path
  return join(dir, path)
}

export function bashWrites(segments: BashParsedSegment[], verdict: Pick<BashVerdict, 'writeTargets'> | null): ShellWrites {
  const files: string[] = []
  const gitDirs: string[] = []
  let dir = '.'
  let complete = true
  for (const { tokens, writeRedirects } of segments) {
    if (tokens[0] === 'cd' && literal(tokens[1])) dir = resolveShellPath(dir, tokens[1])
    if (tokens[0]?.split('/').pop() === 'git') gitDirs.push(resolveShellPath(dir, gitTarget(tokens.slice(1))))
    for (const target of writeRedirects) {
      if (literal(target)) files.push(resolveShellPath(dir, target))
      else complete = false
    }
  }
  for (const path of verdict?.writeTargets ?? []) {
    if (!literal(path)) complete = false
    else if (!segments.some(s => s.writeRedirects.includes(path))) files.push(resolveShellPath(dir, path))
  }
  return { files, gitDirs, complete }
}

export function absoluteToolPath(cwd: string, path: string): string {
  if (path.startsWith('file://')) return fileURLToPath(path)
  return resolve(cwd, path.replace(/^~(?=[\\/]|$)/, () => homedir()))
}

export function pathKey(path: string): string {
  const absolute = resolve(path)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

export async function resourceKey(path: string): Promise<string> {
  // 新建文件也必须归到同一实际父目录（含 Windows 目录联接）。
  let parent = path
  const tail: string[] = []
  for (;;) {
    try { return pathKey(join(await realpath(parent), ...tail)) } catch {
      const next = dirname(parent)
      if (next === parent) return pathKey(path)
      tail.unshift(basename(parent))
      parent = next
    }
  }
}

export async function gitResource(dir: string): Promise<string> {
  let root = dir
  while (!(await stat(join(root, '.git')).catch(() => null))) {
    if (dirname(root) === root) return 'git:' + await resourceKey(dir)
    root = dirname(root)
  }
  return 'git:' + await resourceKey(root)
}

export async function fileRevision(path: string): Promise<string> {
  try {
    const info = await stat(path, { bigint: true })
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    throw error
  }
}

interface Request {
  sessionId: string
  keys: string[]
  grant: () => void
  cancel: (reason: string) => void
}

export interface ScanWindow {
  sessionId: string
  root: string
  ambiguous: boolean
  excluded: Set<string>
}

/** 每次调用原子占用全部资源，无部分持锁等待；无交集的请求直接通过。 */
export class AgentWriteCoordinator {
  private readonly busy = new Set<string>()
  private readonly queue = new Set<Request>()
  private readonly scans = new Set<ScanWindow>()

  private readonly timeoutMs = 60_000

  private drain(): void {
    const reserved = new Set(this.busy)
    for (const request of this.queue) {
      const blocked = request.keys.some(key => reserved.has(key))
      for (const key of request.keys) reserved.add(key)
      if (!blocked) request.grant()
    }
  }

  cancelSession(sessionId: string): void {
    // 移除队首会立即调度后继者，因此先取消同会话中靠后的等待项。
    for (const request of [...this.queue].reverse()) {
      if (request.sessionId === sessionId) request.cancel('会话已取消')
    }
  }

  async run<T>(
    sessionId: string, keys: string[], signal: AbortSignal | undefined,
    onWaiting: (waiting: boolean) => void, execute: () => Promise<T>
  ): Promise<T> {
    signal?.throwIfAborted()
    const blocked = keys.some(key => this.busy.has(key) || [...this.queue].some(r => r.keys.includes(key)))
    if (blocked) {
      onWaiting(true)
      try {
        await new Promise<void>((accept, reject) => {
          const abort = (): void => request.cancel('操作已取消')
          const remove = (): void => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', abort)
            this.queue.delete(request)
          }
          const request: Request = {
            sessionId, keys,
            grant: () => {
              remove()
              for (const key of keys) this.busy.add(key)
              accept()
            },
            cancel: reason => {
              remove()
              reject(new Error(reason))
              this.drain()
            }
          }
          const timer = setTimeout(() => request.cancel('等待写入超时，请重新读取后重试'), this.timeoutMs)
          this.queue.add(request)
          signal?.addEventListener('abort', abort, { once: true })
        })
      } finally {
        onWaiting(false)
      }
    } else {
      for (const key of keys) this.busy.add(key)
    }
    try {
      signal?.throwIfAborted()
      return await execute()
    } finally {
      for (const key of keys) this.busy.delete(key)
      this.drain()
    }
  }

  // 不可确定写目标的 Shell 只在扫描窗口独占时归因。窗口需覆盖异步收尾扫描。
  beginScan(cwd: string, sessionId: string): ScanWindow {
    const window: ScanWindow = { sessionId, root: pathKey(cwd).replace(/[\\/]$/, ''), ambiguous: false, excluded: new Set(this.busy) }
    for (const other of this.scans) {
      if ((window.root + sep).startsWith(other.root + sep) || (other.root + sep).startsWith(window.root + sep)) {
        other.ambiguous = window.ambiguous = true
      }
    }
    this.scans.add(window)
    return window
  }

  exclude(files: string[], sessionId?: string): void {
    for (const window of this.scans) {
      if (window.sessionId !== sessionId) for (const key of files) window.excluded.add(key)
    }
  }

  endScan(window?: ScanWindow): void {
    if (window) this.scans.delete(window)
  }
}
