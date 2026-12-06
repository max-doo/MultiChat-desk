/**
 * 代码块行号测量的共享调度器（工作台切换性能优化 1.3）。
 *
 * 背景：原实现中每个代码块在 useLayoutEffect 里各自同步测量——N 个代码块
 * 交替进行「读布局（强制排版）→ setState（写 DOM）」，整次切换的开销是
 * 排版次数 × 文档规模的平方级（0.75MB 混合文档实测约 3.5s）。
 *
 * 本模块把测量集中到一个 rAF 批次：
 * - 各代码块只登记「需要测量」；调度器在下一帧统一处理；
 * - 处理分两阶段：先对所有待测块连续读完布局（整批只触发一次排版），
 *   再统一回调各块的 setState（React 把多次状态更新合并为一次提交）；
 * - 同一帧内同一块重复登记去重（后登记覆盖先登记）。
 *
 * 观察机制全部集中在调度器，代码块自身不挂任何 IntersectionObserver /
 * ResizeObserver——实测在高密度代码块文档上，每块各挂一套观察器的创建与
 * observe 调用在挂载 commit 阶段就要花掉数秒（2026-12-06 分段计时实证：
 * 310 个块的 RO 创建约 3.6s、IO 创建约 0.6s、逐块 getComputedStyle 查找
 * 滚动容器约 0.6s），比测量本身还贵。替代设计：
 * - 可见性判定不用 IO：flush 时在读阶段顺带比较 getBoundingClientRect 与
 *   视口高度（约一屏提前量），纯读操作且与 coordsAtPos 同处一个排版批次；
 * - 滚动补测不用 IO：调度器在 document 上挂一个共享的捕获阶段 scroll 监听，
 *   滚动后下一帧把「尚未测成」的块重新入队（IO 的 rootMargin 扩展在进入
 *   中间滚动容器裁剪之前就已完成，套多层滚动容器时反而不可靠）；
 * - 宽度变化不用逐块 RO：调度器共享观察编辑器根元素的宽度（折行只随行宽
 *   变化），变化时全部块作废重测。
 *
 * 定位不用 doc.descendants 全文扫描：posAtDOM(contentDOM, 0) 直接按 DOM
 * 映射出文本起点，开销只与节点深度有关且不需要排版。
 */

export interface CodeGutterMeasureEntry {
  /** 去重键：块 id（同一块重复登记以最后一次为准） */
  blockId: string
  /** tiptap editor.view 的弱类型访问（编辑器可能提前销毁，逐次调用时校验） */
  getView: () => CodeGutterPmView | null | undefined
  /** 本块内容的 DOM 锚点（pre 元素，posAtDOM 的输入）——惰性取值：
      登记时刻捕获的元素可能尚未接入视图或被 React 重渲染替换，
      每次测量按 body 重新查询保证拿到当期 DOM */
  getContentDOM: () => HTMLElement | null
  /** 行号槽元素（坐标换算参照系）——同样惰性取值 */
  getGutterEl: () => HTMLElement | null
  /** 应用测量结果（setGutterGeometry 的转发） */
  apply: (geometry: { tops: number[]; height: number } | null) => void
  /** 内部重试计数（调度器维护，登记方不传） */
  retries?: number
}

/** 测量所需的 PM view 最小面（弱类型访问，编辑器可能提前销毁） */
export interface CodeGutterPmView {
  state: {
    doc: {
      resolve: (pos: number) => { parent: { textContent: string } }
      content: { size: number }
    }
  }
  posAtDOM: (dom: Node, offset: number) => number
  coordsAtPos: (pos: number) => { top: number; bottom: number }
}

const pendingEntries = new Map<string, CodeGutterMeasureEntry>()
let scheduledFrame = 0
/** 已测成的块（滚动补测只针对未测成的块；宽度作废时整体清空） */
const measuredBlocks = new Set<string>()
/** 登记过即长期保留的块档案：块卸载时移除。测量用的全部输入都是惰性取值，
    档案不因一次测成而丢弃——宽度作废/内容编辑后的重测都靠它 */
const registry = new Map<string, CodeGutterMeasureEntry>()

let sharedListenersAttached = false
let scrollRequeueFrame = 0
/** 宽度观察按编辑器根元素各持一个：多 markdown pane 并存时全局单观察器
 *  会让非观察 pane 的宽度变化漏判，已测成行号永久错位（阶段一验收实证） */
const widthObservers = new Map<HTMLElement, { observer: ResizeObserver; width: number }>()
/** 内容性失败的块（空代码块等永远测不出几何）：不占重试预算、滚动补测
 *  也不再入队——重新登记（编辑触发）时才清除该标记 */
const finalFailBlocks = new Set<string>()

/** 调度器感知的可见性窗口：当前视口上下各扩一屏（对齐原 IO rootMargin 100%） */
function isNearViewport(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect()
  const vh = window.innerHeight
  return rect.bottom > -vh && rect.top < vh * 2
}

function ensureWidthObserver(anchor: HTMLElement): void {
  // 观察编辑器根元素的宽度：折行只随行宽变化。宽控门控（widthObservedValue）
  // 是必须的——编辑器高度随内容增长会不断触发 RO，裸回调会形成
  // measure→setState→resize→measure 的自激循环（2026-12-03 实证）。
  const root = (anchor.closest('.bn-editor') ?? anchor.parentElement) as HTMLElement | null
  if (!root) return
  if (!root.isConnected || widthObservers.has(root)) return
  const state: { observer: ResizeObserver | null; width: number } = { observer: null, width: -1 }
  const observer = new ResizeObserver(() => {
    if (!root.isConnected) {
      // 编辑器卸载后观察器留着只会空转
      observer.disconnect()
      widthObservers.delete(root)
      return
    }
    const width = root.clientWidth
    if (state.width === -1) {
      // 首次回调只记录基准（RO 对 observe 必发一次初始回调，不是真实变化）
      state.width = width
      return
    }
    if (width === state.width) return
    state.width = width
    // 宽度真实变化：所有测量结果作废，可见块在下一帧重测，
    // 不可见块等滚动到附近后自然补测（未测成态的滚动补测通道）
    measuredBlocks.clear()
    for (const entry of registry.values()) {
      if (finalFailBlocks.has(entry.blockId)) continue
      pendingEntries.set(entry.blockId, { ...entry, retries: 0 })
    }
    ensureFlushScheduled()
  })
  state.observer = observer
  widthObservers.set(root, state as { observer: ResizeObserver; width: number })
  observer.observe(root)
}

function onScrollCapture(): void {
  // 滚动后补测：把「还没测成」的块重新入队，flush 里的可见性门控
  // 会把仍不在视口附近的块挡掉，开销只是一次 rAF 内的纯读扫描
  if (scrollRequeueFrame) return
  scrollRequeueFrame = requestAnimationFrame(() => {
    scrollRequeueFrame = 0
    let any = false
    for (const entry of registry.values()) {
      if (measuredBlocks.has(entry.blockId) || pendingEntries.has(entry.blockId)) continue
      if (finalFailBlocks.has(entry.blockId)) continue
      pendingEntries.set(entry.blockId, { ...entry, retries: 0 })
      any = true
    }
    if (any) ensureFlushScheduled()
  })
}

function onWindowResize(): void {
  // 窗口缩放同时改变视口高度（可见性窗口）与行宽，统一作废重测
  if (registry.size === 0) return
  measuredBlocks.clear()
  for (const entry of registry.values()) {
    if (finalFailBlocks.has(entry.blockId)) continue
    pendingEntries.set(entry.blockId, { ...entry, retries: 0 })
  }
  ensureFlushScheduled()
}

function ensureSharedListeners(): void {
  if (sharedListenersAttached) return
  sharedListenersAttached = true
  document.addEventListener('scroll', onScrollCapture, { capture: true, passive: true })
  window.addEventListener('resize', onWindowResize, { passive: true })
}

function ensureFlushScheduled(): void {
  if (scheduledFrame) return
  scheduledFrame = requestAnimationFrame(() => flushMeasurements())
}

interface MeasureOutcome {
  geometry: { tops: number[]; height: number } | null
  /** 本次是否因「不在视口附近」跳过——跳过不算失败，不占重试预算 */
  deferredByVisibility: boolean
  /** 内容性失败（空代码块等永远无法测出几何）：不再重试、滚动也不入队 */
  finalFailure: boolean
}

function measureEntry(entry: CodeGutterMeasureEntry): MeasureOutcome {
  const skip: MeasureOutcome = { geometry: null, deferredByVisibility: true, finalFailure: false }
  const fail: MeasureOutcome = { geometry: null, deferredByVisibility: false, finalFailure: false }
  const contentFail: MeasureOutcome = { geometry: null, deferredByVisibility: false, finalFailure: true }
  const view = entry.getView()
  const contentDOM = entry.getContentDOM()
  const gutterEl = entry.getGutterEl()
  if (!view) return fail
  if (!contentDOM) return fail
  if (!gutterEl) return fail
  if (!contentDOM.isConnected || !gutterEl.isConnected) return fail
  // 可见性门控：纯读操作，与同帧后续的 coordsAtPos 共处一个排版批次，
  // 第一次读取触发一次整篇排版、后续读取全部复用干净布局
  if (!isNearViewport(gutterEl)) return skip

  // posAtDOM 对未接入视图的节点会抛错，此处由调用侧 try/catch 兜底
  let textBase = -1
  try {
    textBase = view.posAtDOM(contentDOM, 0)
  } catch {
    return fail
  }
  if (textBase < 0) return fail
  // 从实时文档读文本（闭包捕获的 codeText 可能是代际快照）
  const resolved = view.state.doc.resolve(Math.min(textBase, view.state.doc.content.size))
  const liveText = resolved.parent.textContent
  if (!liveText) return contentFail

  const gutterRect = gutterEl.getBoundingClientRect()
  const lineStartOffsets: number[] = [0]
  for (let i = 0; i < liveText.length; i++) {
    if (liveText[i] === '\n') lineStartOffsets.push(i + 1)
  }
  const tops: number[] = []
  let bottomMax = 0
  const docSize = view.state.doc.content.size
  for (const offset of lineStartOffsets) {
    const pos = textBase + offset
    if (pos > docSize) break
    const coords = view.coordsAtPos(pos)
    if (!coords) continue
    tops.push(coords.top - gutterRect.top)
    bottomMax = Math.max(bottomMax, coords.bottom - gutterRect.top)
  }
  if (tops.length === 0) return fail
  return { geometry: { tops, height: bottomMax }, deferredByVisibility: false, finalFailure: false }
}

function flushMeasurements(): void {
  scheduledFrame = 0
  const entries = Array.from(pendingEntries.values())
  pendingEntries.clear()

  // 阶段一：连续读完所有块的布局。第一次读取触发一次整篇排版，
  // 之后的读取复用干净布局；此阶段不做任何 DOM 写入。
  const results: Array<{ entry: CodeGutterMeasureEntry; outcome: MeasureOutcome }> = []
  for (const entry of entries) {
    try {
      results.push({ entry, outcome: measureEntry(entry) })
    } catch {
      // 编辑器销毁/DOM 脱离/位置越界：跳过本块，下次进入视口或尺寸变化时自然重测
      results.push({ entry, outcome: { geometry: null, deferredByVisibility: false, finalFailure: false } })
    }
  }

  // 阶段二：统一应用。React 批处理同帧内的多次 setState 为一次提交，
  // 写入集中发生且之后不再有布局读取，不会形成读写交替的强制排版链。
  for (const { entry, outcome } of results) {
    if (!outcome.geometry) continue
    measuredBlocks.add(entry.blockId)
    entry.apply(outcome.geometry)
  }

  // 有界重试：登记常常发生在节点视图接入 PM 视图之前——此刻 posAtDOM
  // 抛错、测量返回 null，而 IntersectionObserver 只对可见性变化触发，
  // 已经可见且静止不动的块再无重测机会（2026-12-06 生产实证整篇 0 块测上）。
  // null 结果的块自动续登若干帧，跨过挂载/接入的空窗后自然测成。
  // 因可见性跳过的块不算失败：它们留在档案里，由共享 scroll 监听在
  // 滚动接近时重新入队。
  const MAX_RETRIES = 8
  let retryPending = false
  for (const { entry, outcome } of results) {
    if (outcome.geometry !== null || outcome.deferredByVisibility) continue
    if (outcome.finalFailure) {
      // 内容性失败（空块）：标记后不再消耗任何重试/滚动通道，
      // 内容编辑触发的重新登记会清除标记
      finalFailBlocks.add(entry.blockId)
      continue
    }
    const retries = (entry.retries ?? 0) + 1
    if (retries > MAX_RETRIES) continue
    pendingEntries.set(entry.blockId, { ...entry, retries })
    retryPending = true
  }
  if (retryPending) ensureFlushScheduled()
}

/** 登记一个待测块并刷新其档案；同一块重复登记以最后一次为准 */
export function scheduleCodeGutterMeasure(entry: CodeGutterMeasureEntry): void {
  registry.set(entry.blockId, entry)
  pendingEntries.set(entry.blockId, { ...entry, retries: 0 })
  finalFailBlocks.delete(entry.blockId)
  ensureSharedListeners()
  const anchor = entry.getGutterEl()
  if (anchor) ensureWidthObserver(anchor)
  ensureFlushScheduled()
}

/** 注销某块（卸载/切换为不测量状态时调用）：同时清除待测登记与档案 */
export function cancelCodeGutterMeasure(blockId: string): void {
  pendingEntries.delete(blockId)
  registry.delete(blockId)
  measuredBlocks.delete(blockId)
  finalFailBlocks.delete(blockId)
}
