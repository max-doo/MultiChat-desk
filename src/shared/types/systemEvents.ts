/**
 * 系统级资源事件（内存压力、渲染进程崩溃回收）的共享契约。
 *
 * 内存阈值故意保守：单 <webview> 常规占用 150~400MB，多面板并行时总量
 * 很容易到 2~4GB；宁可不触发也不误报——阈值只用于提示渲染层回收
 * 休眠候选，不构成硬杀依据。dev 模式进程更多，因此阈值按宽裕量设置。
 */

/** 全应用渲染进程内存合计高水位（MB）。 */
export const MEMORY_PRESSURE_TOTAL_HIGH_MB = 6144
/** 单个进程内存高水位（MB）。 */
export const MEMORY_PRESSURE_SINGLE_HIGH_MB = 2048
/** 内存压力检测间隔（ms）。 */
export const MEMORY_PRESSURE_POLL_INTERVAL_MS = 10_000
/** 恢复后需要连续低于高水位这么多毫秒才解除压力态（滞后防抖，防 thrashing）。 */
export const MEMORY_PRESSURE_RECOVER_HYSTERESIS_MS = 5_000
/** 压力持续期间重复广播的最小间隔（ms），避免渲染层被事件淹没。 */
export const MEMORY_PRESSURE_REPEAT_MS = 30_000

export interface MemoryPressureProcessInfo {
  webContentsId: number
  pid: number
  memoryMB: number
}

export interface SystemMemoryPressureEvent {
  level: 'high'
  totalMemoryMB: number
  /** 内存占用超过单进程高水位的 webview 渲染进程列表（降序）。 */
  hotProcesses: MemoryPressureProcessInfo[]
}

export interface SystemRenderProcessGoneEvent {
  webContentsId: number
  reason: string
  exitCode: number
}
