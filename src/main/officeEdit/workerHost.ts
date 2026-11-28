/**
 * office engine worker 宿主：生命周期 + Promise RPC 封装。
 * worker 文件由 electron.vite.config.ts 的 multichat:office-worker 插件经 esbuild 产出到
 * out/main/officeEngineWorker.cjs（CJS、依赖全内联，与主 bundle 同目录）。
 * 崩溃/异常退出后自动重建；重建时丢失的会话由 officeEditSessionService 用持有的字节恢复。
 */
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { copyFileSync, mkdirSync } from 'node:fs'
import { app } from 'electron'

interface PendingCall {
  resolve: (data: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

let worker: Worker | null = null
let workerGeneration = 0
let nextCallId = 1
const pending = new Map<number, PendingCall>()
const restartChain: Promise<void> = Promise.resolve()

function workerSourcePath(): string {
  return join(__dirname, 'officeEngineWorker.cjs')
}

/**
 * 定位可执行 worker 文件：asar 包内路径对 node:worker_threads 不可靠，
 * packaged 模式首次启动把文件复制到 userData 下再启动；dev 模式直接用 out/ 产物。
 */
function resolveWorkerExecPath(): string {
  const source = workerSourcePath()
  if (!app.isPackaged) return source
  try {
    const targetDir = join(app.getPath('userData'), 'office-engine')
    mkdirSync(targetDir, { recursive: true })
    const target = join(targetDir, 'officeEngineWorker.cjs')
    copyFileSync(source, target)
    return target
  } catch {
    return source
  }
}

function failAllPending(err: Error): void {
  for (const [, call] of pending) {
    clearTimeout(call.timer)
    call.reject(err)
  }
  pending.clear()
}

function spawnWorker(): Worker {
  const execPath = resolveWorkerExecPath()
  const instance = new Worker(execPath)
  workerGeneration += 1
  const generation = workerGeneration

  instance.on('message', (message: { id: number; ok: boolean; data?: unknown; error?: string }) => {
    const call = pending.get(message.id)
    if (!call) return
    pending.delete(message.id)
    clearTimeout(call.timer)
    if (message.ok) call.resolve(message.data)
    else call.reject(new Error(message.error || 'office worker error'))
  })

  const onDead = (reason: unknown): void => {
    if (workerGeneration !== generation) return
    if (worker === instance) worker = null
    failAllPending(new Error(`office engine worker died: ${reason instanceof Error ? reason.message : String(reason)}`))
  }
  instance.on('error', onDead)
  instance.on('exit', (code) => {
    if (code !== 0) onDead(new Error(`exit code ${code}`))
    else if (worker === instance) worker = null
  })

  return instance
}

export async function ensureOfficeWorker(): Promise<void> {
  if (worker) return
  await restartChain
  if (worker) return
  worker = spawnWorker()
  // 启动自检：parse 依赖不可用时让错误在首次调用就暴露，而不是潜伏到保存时
  await callOfficeEngine('ping', {}, 10_000)
}

export function terminateOfficeWorker(): void {
  const instance = worker
  worker = null
  failAllPending(new Error('office engine worker terminated'))
  if (instance) void instance.terminate()
}

export async function callOfficeEngine<T = unknown>(
  method: string,
  payload: Record<string, unknown>,
  timeoutMs = 120_000,
  transferList?: ArrayBuffer[]
): Promise<T> {
  await ensureOfficeWorker()
  const instance = worker
  if (!instance) throw new Error('office engine worker unavailable')
  const id = nextCallId++
  return new Promise<T>((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      rejectPromise(new Error(`office engine ${method} timeout`))
    }, timeoutMs)
    pending.set(id, {
      resolve: (data) => resolvePromise(data as T),
      reject: rejectPromise,
      timer
    })
    try {
      instance.postMessage({ id, method, payload }, transferList ?? [])
    } catch (err) {
      pending.delete(id)
      clearTimeout(timer)
      rejectPromise(err instanceof Error ? err : new Error(String(err)))
    }
  })
}
