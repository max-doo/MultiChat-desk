/**
 * Markdown 内嵌 HTML 预览的集中式视口调度器与消息分发器。
 *
 * 设计约束（参考 codeGutterScheduler.ts 与 KNOWLEDGE.md large-doc-perf）：
 * - 零逐块宿主 Observer：不在每个代码块各自挂载 IntersectionObserver / ResizeObserver，
 *   全应用只维护 1 个 capture scroll、1 个 resize 与 1 个 window message 监听；
 * - 迟滞视口门控：进入视口上下 0.5 屏挂载 iframe，移出上下 1.5 屏才休眠卸载，
 *   非激活 tab（surfaceActive=false）立即休眠释放 WebContents/图层内存；
 * - 并发上限 + 分帧错峰挂载：最多同时挂载 6 个活跃 iframe，单帧最多新挂 2 个，
 *   避免打开含大量 HTML 代码块的文档时主线程长任务卡顿；
 * - 复用的惰性视口激活槽（registerLazyViewportSlot）：外部文件嵌入块只在进入视口附近时
 *   才触发 IPC 读盘，避免打开长文档时瞬间并发读取全部引用文件。
 */
import { parseHtmlPreviewMessage } from './htmlPreviewUtils'

export const MAX_ACTIVE_HTML_IFRAMES = 6
export const MAX_MOUNTS_PER_FRAME = 2
export const MOUNT_MARGIN_VIEWPORT_RATIO = 0.5
export const UNMOUNT_MARGIN_VIEWPORT_RATIO = 1.5

export interface HtmlPreviewCandidate {
  frameId: string
  top: number
  bottom: number
  height: number
  isCurrentlyMounted: boolean
  isActiveSurface: boolean
}

export interface HtmlPreviewScheduleConfig {
  viewportHeight: number
  maxActive?: number
  maxNewMountsPerTick?: number
  mountMarginRatio?: number
  unmountMarginRatio?: number
}

export interface HtmlPreviewActivationResult {
  nextMountedIds: Set<string>
  hasMorePending: boolean
}

export function computeHtmlPreviewActivations(
  candidates: readonly HtmlPreviewCandidate[],
  config: HtmlPreviewScheduleConfig
): HtmlPreviewActivationResult {
  const vh = config.viewportHeight
  const maxActive = Math.max(0, config.maxActive ?? MAX_ACTIVE_HTML_IFRAMES)
  const maxNewMounts = Math.max(0, config.maxNewMountsPerTick ?? MAX_MOUNTS_PER_FRAME)
  const mountMarginRatio = config.mountMarginRatio ?? MOUNT_MARGIN_VIEWPORT_RATIO
  const unmountMarginRatio = config.unmountMarginRatio ?? UNMOUNT_MARGIN_VIEWPORT_RATIO

  if (vh <= 0 || maxActive === 0 || candidates.length === 0) {
    return { nextMountedIds: new Set(), hasMorePending: false }
  }

  const mountTop = -vh * mountMarginRatio
  const mountBottom = vh * (1 + mountMarginRatio)
  const keepTop = -vh * unmountMarginRatio
  const keepBottom = vh * (1 + unmountMarginRatio)
  const viewportCenter = vh * 0.5

  const eligible: Array<{ candidate: HtmlPreviewCandidate; distance: number }> = []
  for (const candidate of candidates) {
    if (!candidate.isActiveSurface || candidate.height <= 0) continue
    const inZone = candidate.isCurrentlyMounted
      ? candidate.bottom > keepTop && candidate.top < keepBottom
      : candidate.bottom > mountTop && candidate.top < mountBottom
    if (!inZone) continue
    const boxCenter = (candidate.top + candidate.bottom) * 0.5
    eligible.push({
      candidate,
      distance: Math.abs(boxCenter - viewportCenter)
    })
  }

  eligible.sort((a, b) => {
    if (a.distance !== b.distance) return a.distance - b.distance
    if (a.candidate.isCurrentlyMounted !== b.candidate.isCurrentlyMounted) {
      return a.candidate.isCurrentlyMounted ? -1 : 1
    }
    return 0
  })

  const targetPool = eligible.slice(0, maxActive)
  const nextMountedIds = new Set<string>()
  let newMountsUsed = 0
  let hasMorePending = false

  for (const { candidate } of targetPool) {
    if (candidate.isCurrentlyMounted) {
      nextMountedIds.add(candidate.frameId)
    } else if (newMountsUsed < maxNewMounts) {
      nextMountedIds.add(candidate.frameId)
      newMountsUsed += 1
    } else {
      hasMorePending = true
    }
  }

  return { nextMountedIds, hasMorePending }
}

export interface HtmlPreviewSlotEntry {
  frameId: string
  getContainerEl: () => HTMLElement | null
  getIframe: () => HTMLIFrameElement | null
  isSurfaceActive: () => boolean
  isMounted: () => boolean
  setMounted: (mounted: boolean) => void
  onResize: (height: number) => void
}

export interface LazyViewportSlotEntry {
  getContainerEl: () => HTMLElement | null
  isSurfaceActive: () => boolean
  onVisible: () => void
}

const registry = new Map<string, HtmlPreviewSlotEntry>()
const lazyRegistry = new Map<string, LazyViewportSlotEntry>()
let listenersAttached = false
let scheduledFrame = 0

function onWindowMessage(event: MessageEvent): void {
  const parsed = parseHtmlPreviewMessage(event.data)
  if (!parsed) return
  const entry = registry.get(parsed.frameId)
  if (!entry) return
  const iframe = entry.getIframe()
  if (!iframe || iframe.contentWindow !== event.source) return
  entry.onResize(parsed.height)
}

function onScrollOrResize(): void {
  requestHtmlPreviewSchedule()
}

function syncSharedListeners(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const hasAny = registry.size > 0 || lazyRegistry.size > 0
  if (hasAny && !listenersAttached) {
    listenersAttached = true
    document.addEventListener('scroll', onScrollOrResize, { capture: true, passive: true })
    window.addEventListener('resize', onScrollOrResize, { passive: true })
    window.addEventListener('message', onWindowMessage)
  } else if (!hasAny && listenersAttached) {
    listenersAttached = false
    document.removeEventListener('scroll', onScrollOrResize, { capture: true })
    window.removeEventListener('resize', onScrollOrResize)
    window.removeEventListener('message', onWindowMessage)
    if (scheduledFrame) {
      cancelAnimationFrame(scheduledFrame)
      scheduledFrame = 0
    }
  }
}

function flushSchedule(): void {
  scheduledFrame = 0
  if ((registry.size === 0 && lazyRegistry.size === 0) || typeof window === 'undefined') return

  const vh = window.innerHeight
  const mountTop = -vh * MOUNT_MARGIN_VIEWPORT_RATIO
  const mountBottom = vh * (1 + MOUNT_MARGIN_VIEWPORT_RATIO)

  // 阶段一：批量只读布局测量，避免读写交替引发强制排版链
  const entries = Array.from(registry.values())
  const candidates: HtmlPreviewCandidate[] = entries.map((entry) => {
    const container = entry.getContainerEl()
    if (!container || !container.isConnected) {
      return {
        frameId: entry.frameId,
        top: 0,
        bottom: 0,
        height: 0,
        isCurrentlyMounted: entry.isMounted(),
        isActiveSurface: false
      }
    }
    const rect = container.getBoundingClientRect()
    return {
      frameId: entry.frameId,
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
      isCurrentlyMounted: entry.isMounted(),
      isActiveSurface: entry.isSurfaceActive()
    }
  })

  const lazyHits: Array<{ id: string; entry: LazyViewportSlotEntry }> = []
  if (vh > 0 && lazyRegistry.size > 0) {
    for (const [id, entry] of lazyRegistry) {
      if (!entry.isSurfaceActive()) continue
      const container = entry.getContainerEl()
      if (!container || !container.isConnected) continue
      const rect = container.getBoundingClientRect()
      if (rect.height > 0 && rect.bottom > mountTop && rect.top < mountBottom) {
        lazyHits.push({ id, entry })
      }
    }
  }

  // 阶段二：计算激活集合（迟滞窗口 + 并发上限 + 单帧错峰）
  const { nextMountedIds, hasMorePending } = computeHtmlPreviewActivations(candidates, {
    viewportHeight: vh
  })

  // 阶段三：集中应用挂载/休眠状态切换与惰性首次可见触发
  for (const entry of entries) {
    const shouldMount = nextMountedIds.has(entry.frameId)
    if (shouldMount !== entry.isMounted()) {
      entry.setMounted(shouldMount)
    }
  }

  if (lazyHits.length > 0) {
    for (const { id, entry } of lazyHits) {
      if (lazyRegistry.get(id) === entry) {
        lazyRegistry.delete(id)
        entry.onVisible()
      }
    }
    syncSharedListeners()
  }

  if (hasMorePending) {
    requestHtmlPreviewSchedule()
  }
}

export function requestHtmlPreviewSchedule(): void {
  if (typeof window === 'undefined' || (registry.size === 0 && lazyRegistry.size === 0)) return
  if (scheduledFrame) return
  scheduledFrame = requestAnimationFrame(flushSchedule)
}

export function registerHtmlPreviewSlot(entry: HtmlPreviewSlotEntry): void {
  registry.set(entry.frameId, entry)
  syncSharedListeners()
  requestHtmlPreviewSchedule()
}

export function unregisterHtmlPreviewSlot(frameId: string): void {
  registry.delete(frameId)
  syncSharedListeners()
}

export function registerLazyViewportSlot(id: string, entry: LazyViewportSlotEntry): void {
  lazyRegistry.set(id, entry)
  syncSharedListeners()
  requestHtmlPreviewSchedule()
}

export function unregisterLazyViewportSlot(id: string): void {
  lazyRegistry.delete(id)
  syncSharedListeners()
}
