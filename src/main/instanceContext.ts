/**
 * 并行开发实例上下文。
 *
 * 背景：Electron 的单实例锁以 userData 目录为粒度。开发态所有进程默认共用
 * 同一 userData，导致多条工作线（多个 Codex session 并行调试）互相抢占实例。
 *
 * 解法：开发态声明 MULTIDECK_INSTANCE=<id> 后，在请求单实例锁之前把 userData
 * 重定向到 `<userData>/instance-<id>`，锁、登录态、配置、历史随目录天然隔离；
 * 守护进程管道与 CDP 调试端口也按实例派生，避免交叉干扰。
 *
 * 生产版（打包后）忽略该环境变量，行为与原先完全一致。
 */
import { app } from 'electron'
import os from 'os'
import path from 'path'
import { normalizeInstanceId, hashInstanceId } from '../shared/utils/instanceId'

/** 当前实例 ID；未打包且声明了 MULTIDECK_INSTANCE 时非空。 */
export function getInstanceId(): string | null {
  if (app.isPackaged) return null
  return normalizeInstanceId(process.env.MULTIDECK_INSTANCE)
}

/**
 * 把 userData 重定向到实例专属子目录。
 * 必须在 app.requestSingleInstanceLock() 之前调用——锁的互斥键由 userData 派生，
 * 重定向后同一实例 ID 的重复启动仍走 second-instance 聚焦已有窗口，
 * 不同实例 ID 则互不干扰。未声明实例 ID 时保持默认目录不变。
 */
export function applyInstanceUserDataDir(): void {
  const instanceId = getInstanceId()
  if (!instanceId) return
  const base = app.getPath('userData')
  const target = path.join(base, `instance-${instanceId}`)
  app.setPath('userData', target)
}

/** 守护进程 IPC 端点：实例化后加后缀，避免并行实例共用同一管道交叉执行 CLI 任务。 */
export function getDaemonPipePath(): string {
  const instanceId = getInstanceId()
  const suffix = instanceId ? `-${instanceId}` : ''
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\multideck-daemon${suffix}`
  }
  return path.join(os.tmpdir(), `multideck-daemon-${process.getuid?.() ?? 'user'}${suffix}.sock`)
}

/**
 * CDP 调试端口：显式 MULTIDECK_DEBUG_PORT 优先；实例化时按 ID 哈希派生
 * 9300-9799 区间的稳定端口，避免并行实例争抢默认 9223。
 */
export function getDebugPort(): number {
  const explicit = Number(process.env.MULTIDECK_DEBUG_PORT)
  if (Number.isFinite(explicit) && explicit > 0) return explicit
  const instanceId = getInstanceId()
  if (!instanceId) return 9223
  return 9300 + (hashInstanceId(instanceId) % 500)
}
