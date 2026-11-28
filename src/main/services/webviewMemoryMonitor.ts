/**
 * 渲染进程内存压力监控（Phase 2a 防 OOM 底座）。
 *
 * 工作方式：
 * - 定时读取 app.getAppMetrics()（memoryKB 跨平台统一按 KB 处理，折算 MB）；
 * - 通过 webContents.getOSProcessId() 把进程 PID 映射回 webContentsId；
 * - 超过共享常量高水位时向所有窗口广播 system:memory-pressure；
 * - 恢复采用滞后防抖（连续低于水位 N ms 才解除），防止边界值抖动反复触发；
 * - 持续高压期间按 MEMORY_PRESSURE_REPEAT_MS 节流重发，避免淹没渲染层。
 *
 * 同时监听全部 webContents 的 render-process-gone，广播 system:render-process-gone
 * 供渲染层终止失效目标的轮询并回收配额。
 */
import { app, BrowserWindow, webContents as webContentsModule } from 'electron'
import {
  MEMORY_PRESSURE_TOTAL_HIGH_MB,
  MEMORY_PRESSURE_SINGLE_HIGH_MB,
  MEMORY_PRESSURE_POLL_INTERVAL_MS,
  MEMORY_PRESSURE_RECOVER_HYSTERESIS_MS,
  MEMORY_PRESSURE_REPEAT_MS,
  type MemoryPressureProcessInfo,
  type SystemMemoryPressureEvent,
  type SystemRenderProcessGoneEvent
} from '../../shared/types/systemEvents'

let timer: NodeJS.Timeout | null = null
let pressureActive = false
let belowSince: number | null = null
let lastBroadcastAt = 0
const hookedWebContents = new WeakSet<Electron.WebContents>()

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, payload)
    }
  }
}

function collectMetrics(): { totalMB: number; hot: MemoryPressureProcessInfo[] } {
  const metrics = app.getAppMetrics()
  const byPid = new Map<number, number>()
  for (const metric of metrics) {
    const kb =
      (metric.memory as { workingSetSize?: number; privateBytes?: number }).workingSetSize ??
      (metric.memory as { privateBytes?: number }).privateBytes ??
      0
    byPid.set(metric.pid, kb / 1024)
  }
  let totalMB = 0
  for (const mb of byPid.values()) totalMB += mb

  const hot: MemoryPressureProcessInfo[] = []
  for (const wc of webContentsModule.getAllWebContents()) {
    if (wc.isDestroyed()) continue
    // 只统计实际承载网页内容的 webview；宿主窗口自身进程不在配额治理范围
    if (wc.getType() !== 'webview') continue
    let pid = 0
    try {
      pid = wc.getOSProcessId()
    } catch {
      continue
    }
    const memoryMB = byPid.get(pid)
    if (memoryMB === undefined) continue
    if (memoryMB >= MEMORY_PRESSURE_SINGLE_HIGH_MB) {
      hot.push({ webContentsId: wc.id, pid, memoryMB: Math.round(memoryMB) })
    }
  }
  hot.sort((a, b) => b.memoryMB - a.memoryMB)
  return { totalMB: Math.round(totalMB), hot }
}

function tick(): void {
  try {
    const { totalMB, hot } = collectMetrics()
    const overHigh = totalMB >= MEMORY_PRESSURE_TOTAL_HIGH_MB || hot.length > 0
    const now = Date.now()

    if (!overHigh) {
      if (pressureActive) {
        belowSince ??= now
        if (now - belowSince >= MEMORY_PRESSURE_RECOVER_HYSTERESIS_MS) {
          pressureActive = false
          belowSince = null
          lastBroadcastAt = 0
        }
      }
      return
    }
    belowSince = null
    if (!pressureActive) {
      pressureActive = true
      lastBroadcastAt = 0
    }
    if (lastBroadcastAt !== 0 && now - lastBroadcastAt < MEMORY_PRESSURE_REPEAT_MS) return
    lastBroadcastAt = now
    const payload: SystemMemoryPressureEvent = {
      level: 'high',
      totalMemoryMB: totalMB,
      hotProcesses: hot
    }
    broadcast('system:memory-pressure', payload)
  } catch (error) {
    console.warn('[MemoryMonitor] tick failed:', error)
  }
}

function hookRenderProcessGone(wc: Electron.WebContents): void {
  if (hookedWebContents.has(wc)) return
  hookedWebContents.add(wc)
  wc.on('render-process-gone', (_event, details) => {
    const payload: SystemRenderProcessGoneEvent = {
      webContentsId: wc.id,
      reason: details?.reason ?? 'unknown',
      exitCode: details?.exitCode ?? -1
    }
    console.warn('[MemoryMonitor] render-process-gone:', payload.webContentsId, payload.reason)
    broadcast('system:render-process-gone', payload)
  })
}

export function initWebviewMemoryMonitor(): void {
  if (timer) return
  // app 级监听：覆盖所有窗口与 webview 的 webContents，无需逐个宿主注册。
  app.on('web-contents-created', (_event, contents) => {
    hookRenderProcessGone(contents)
  })
  for (const wc of webContentsModule.getAllWebContents()) {
    hookRenderProcessGone(wc)
  }
  timer = setInterval(tick, MEMORY_PRESSURE_POLL_INTERVAL_MS)
  timer.unref?.()
}

export function stopWebviewMemoryMonitor(): void {
  if (timer) {
    clearInterval(timer)
    timer = null
  }
}
