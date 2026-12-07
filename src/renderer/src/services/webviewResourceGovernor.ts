// WebviewResourceGovernor（设计文档第七章，防 OOM 主体）
//
// 全应用活跃 <webview> 配额治理的统一裁决层（软上限 6 / 硬上限 8）：
// - 容量接管：appStore.enforceWebviewCapacity 委托本模块裁决——
//   >8 时淘汰非豁免 LRU，豁免语义与 7.2 白名单一致；
// - 单位登记：legacy slot-N/modelId 与 free ai pane 走 appStore.webviewRefs（WebviewCard）；
//   free web 面板标签不经 WebviewCard，由 useWebTabLRU 经 registerWebTab 额外登记；
// - 休眠豁免白名单（绝不主动休眠）：可见面板（free 布局内）、采集热区 AI
//   （streaming/pendingUrlCapture）、上传进行中的 AI（sendFreeUnified 保护窗口）、
//   运行/待批 Agent 面板（无 <webview>，不占配额）；
// - 内存压力消费：onSystemMemoryPressure → 按 LRU 逐枚休眠非豁免单位（web 标签含温备，
//   LRU 救援链负责纠偏），连续高压重复广播时持续收敛；
// - render-process-gone：webContentsId 反查 free 监控目标执行抢救脱钩（主界面 slot 通道
//   监控的轮询循环按 wcId 比对自行终态化，无需额外介入）；
// - 恢复入场裁决：planRestoreAdmission 决定恢复历史/预设时哪些 ai 面板以
//   预休眠快照态还原（点击唤醒），admitAutoResume 供 useWebviewLifecycle 的
//   dom-ready 自动唤醒门禁（硬上限内放行，溢出保持休眠）。
import { useAppStore } from '../store/appStore'
import { useFreeWorkbenchStore } from '../store/freeWorkbenchStore'
import type { WebviewCardRef } from '../components/WebviewCard'
import type { FreeWebTabViewHandle } from '../components/free/web/FreeWebTabView'

export const WEBVIEW_SOFT_CAP = 6
export const WEBVIEW_HARD_CAP = 8

/** free web 面板标签注册条目（生命周期由 useWebTabLRU/FreeWebTabView 挂载维护） */
export interface WebTabRegistration {
  paneId: string
  tabId: string
  handle: FreeWebTabViewHandle
}

export interface GovernorUnit {
  /** 单位唯一键：ai pane → paneId；web tab → `${paneId}::${tabId}`；legacy → modelId */
  key: string
  kind: 'free-ai' | 'free-web-tab' | 'legacy' | 'kb-ai' | 'kb-web-tab'
  ref?: WebviewCardRef
  handle?: FreeWebTabViewHandle
  paneId?: string
  tabId?: string
  /** 休眠中不计入活跃配额 */
  hibernated: boolean
  /** 豁免白名单命中原因（空字符串表示不豁免） */
  exemptReason: string
  lastActiveAt: number
}

const tabRegistry = new Map<string, WebTabRegistration>()

// ── 知识库侧边栏（kb）单位源注入 ──
//
// governor 保持 store 中立：kb 面板实例的位置派生态（主栏当前/副栏激活/缓存/折叠）
// 与上传热区由 kbGovernorBridge 在模块加载时注册提供，本模块不反向 import workbenchStore。
// kb 的 AI WebviewCard 经 appStore.webviewRefs 以 `kb-panel-{panelId}-{modelId}` 键登记
//（legacy 循环跳过该前缀），kb 浏览器标签经 registerWebTab 以
// `kb-panel-{panelId}::tabId` 键登记（fw.panes 反查不命中时按本输入判定）。
export interface KbGovernorSnapshot {
  /** 全部 kb 面板实例（kind 用于区分 ai/web 单位源语义） */
  panels: Array<{ id: string; kind: string; platform?: string }>
  /** 可见性豁免面板：主栏当前 + 副栏激活且展开（在屏前提下）——卡级判定（仅当前平台卡豁免） */
  exemptPanelIds: Set<string>
  /** 热区豁免面板：上传/会话导航进行中——面板级判定（脚本驱动可能跨平台卡，全部卡豁免） */
  hotPanelIds: Set<string>
  /** 豁免浏览器标签键（`kb-panel-{id}::tabId`，活动标签粒度，对齐 free） */
  exemptWebTabKeys: Set<string>
}

let kbGovernorProvider: (() => KbGovernorSnapshot) | null = null

export function registerKbGovernorProvider(provider: () => KbGovernorSnapshot): void {
  kbGovernorProvider = provider
}

/** Governor 主动强休的 web 温备标签（key = `${paneId}::${tabId}`）：
 *  LRU 救援链遇此标记跳过被动唤醒；用户点击激活该标签即消费标记恢复唤醒 */
const governorHibernatedTabs = new Set<string>()

export function markGovernorHibernatedTab(paneId: string, tabId: string): void {
  governorHibernatedTabs.add(`${paneId}::${tabId}`)
}

export function isGovernorHibernatedTab(paneId: string, tabId: string): boolean {
  return governorHibernatedTabs.has(`${paneId}::${tabId}`)
}

/** 用户显式激活标签（点击/输入导航）即消费强休标记——此后的唤醒是用户意图，不再拦截 */
export function consumeGovernorHibernatedTab(paneId: string, tabId: string): boolean {
  return governorHibernatedTabs.delete(`${paneId}::${tabId}`)
}

/** 标签关闭/面板销毁时清除强休标记：键随实例消亡失去意义，
 *  只进不出会让 Set 随开关标签长期累积。tabId 缺省时清除该面板全部标记。 */
export function dropGovernorHibernatedMark(paneId: string, tabId?: string): void {
  if (tabId) {
    governorHibernatedTabs.delete(`${paneId}::${tabId}`)
    return
  }
  const prefix = `${paneId}::`
  for (const key of governorHibernatedTabs) {
    if (key.startsWith(prefix)) governorHibernatedTabs.delete(key)
  }
}

/** 退休温存期：切出布局的非豁免面板超过该时长后真卸载（先休眠快照再摘除挂载） */
export const RETIRED_PANE_TTL_MS = 15_000
const RETIRED_SWEEP_INTERVAL_MS = 3_000

function isAiPaneHot(paneId: string): boolean {
  const state = useAppStore.getState()
  if (state.isFreePaneHot(paneId)) return true
  // 统一群发发送中：目标面板输入正被脚本驱动，休眠会截断发送
  if (state.freeMonitor.currentTurn) {
    const entry = state.freeMonitor.currentTurn.panes[paneId]
    if (entry && entry.status !== 'complete' && entry.status !== 'detached' && entry.status !== 'timeout') {
      return true
    }
  }
  return false
}

/** 收集当前全部 webview 单位并判定豁免态（排序在裁决处做，本函数只产事实） */
export function collectGovernorUnits(): GovernorUnit[] {
  const app = useAppStore.getState()
  const fw = useFreeWorkbenchStore.getState()
  // 可见豁免必须要求自由工作台页面真实在屏：free 页面首次进入后常驻 display:none
  // 保活（webview 零重载），若只按布局归属判定，切去其他模式后全部 free 面板仍豁免，
  // enforceCapacity 与内存压力收敛对它们完全失效（live 面板对配额治理免疫）。
  // 页面不可见时面板退回普通 LRU 单位：可被休眠（快照保 URL/草稿/滚动），
  // 回切点击/自动唤醒即恢复，零重载体验不受损。
  const freePageOnScreen = app.currentPage === 'main' && app.productMode === 'free_workbench'
  const visiblePaneIds = new Set(
    fw.layout && freePageOnScreen ? Object.keys(fw.panes).filter((id) => fw.panes[id]) : []
  )
  const units: GovernorUnit[] = []

  // legacy / free ai：共享 webviewRefs 键空间（slot-N 重复键跳过，与旧实现一致）
  const kbSnapshot = kbGovernorProvider?.() ?? null
  for (const [key, ref] of app.webviewRefs.entries()) {
    if (key.startsWith('slot-')) continue
    if (!ref || typeof ref.isHibernated !== 'function') continue
    // kb AI 面板单位由下方 kb 单位源接管：豁免语义是位置派生态而非 legacy 的 activeModels
    if (key.startsWith('kb-panel-')) {
      // 键空间 kb-panel-{panelId}-{modelId}（面板内多平台保活各一张卡）：
      // panelId 提取不能裸切——平台 id 含连字符时前缀歧义，改为用实例表前缀匹配反查
      const remainder = key.slice('kb-panel-'.length)
      const panelEntry = kbSnapshot?.panels.find(
        (p) => p.kind === 'ai' && (remainder === p.id || remainder.startsWith(`${p.id}-`))
      )
      if (!kbSnapshot || !panelEntry) continue
      const panelId = panelEntry.id
      const modelId = remainder.startsWith(`${panelId}-`) ? remainder.slice(panelId.length + 1) : ''
      // 卡级豁免（面板内多平台保活）：只有当前平台的卡随面板可见豁免；
      // 切走平台的卡本应由 reconcile 挂起，宽限期内存压淘汰是正当收敛
      const isCurrentCard = modelId === '' || panelEntry.platform === modelId
      units.push({
        key,
        kind: 'kb-ai',
        ref,
        paneId: key,
        hibernated: ref.isHibernated(),
        // 豁免拆两层：可见性卡级（切走的平台卡正当淘汰），热区面板级（脚本驱动跨卡不可截断）
        exemptReason: kbSnapshot.hotPanelIds.has(panelId)
          ? 'hot'
          : kbSnapshot.exemptPanelIds.has(panelId) && isCurrentCard
            ? 'visible'
            : '',
        lastActiveAt: app.activeWebviewTimes.get(key) || 0
      })
      continue
    }
    const pane = fw.panes[key]
    const isFreeAi = pane?.type === 'ai'
    let exemptReason = ''
    if (isFreeAi) {
      if (visiblePaneIds.has(key)) exemptReason = 'visible'
      else if (isAiPaneHot(key)) exemptReason = 'hot'
    } else {
      // legacy 通道：主窗口可见时的 activeModels 豁免（原 enforceWebviewCapacity 语义）
      if (app.isMainWindowVisible && app.activeModels.some((m) => m.id === key)) {
        exemptReason = 'visible'
      } else if (app.isFreePaneHot(key)) {
        exemptReason = 'hot'
      }
    }
    units.push({
      key,
      kind: isFreeAi ? 'free-ai' : 'legacy',
      ref,
      paneId: isFreeAi ? key : undefined,
      hibernated: ref.isHibernated(),
      exemptReason,
      lastActiveAt: app.activeWebviewTimes.get(key) || 0
    })
  }

  // free web 标签：活跃标签按可见性豁免；温备标签不豁免——内存压力下 Governor
  // 可将其休眠（经 governorHibernatedTabs 标记与 LRU 救援链协同，避免唤醒抖动；
  // 用户点击激活该标签即消费标记恢复唤醒，详见 useWebTabLRU）
  for (const [key, entry] of tabRegistry.entries()) {
    const pane = fw.panes[entry.paneId]
    if (!pane || pane.type !== 'web') {
      // kb 浏览器面板标签：paneId 键空间 kb-panel-{panelId}，不在 fw.panes 中——
      // 旧实现在这里静默丢弃，kb 侧 webview 整体游离在配额之外（dev-plan 治理缺口）。
      if (entry.paneId.startsWith('kb-panel-') && kbSnapshot) {
        const panelId = entry.paneId.slice('kb-panel-'.length)
        if (!kbSnapshot.panels.some((p) => p.id === panelId && p.kind === 'browser')) continue
        units.push({
          key,
          kind: 'kb-web-tab',
          handle: entry.handle,
          paneId: entry.paneId,
          tabId: entry.tabId,
          hibernated: entry.handle.isHibernated(),
          exemptReason: kbSnapshot.exemptWebTabKeys.has(key) ? 'visible' : '',
          lastActiveAt: app.activeWebviewTimes.get(key) || 0
        })
      }
      continue
    }
    const isActiveTab = pane.activeTabId === entry.tabId
    let exemptReason = ''
    if (visiblePaneIds.has(entry.paneId) && isActiveTab) exemptReason = 'visible'
    units.push({
      key,
      kind: 'free-web-tab',
      handle: entry.handle,
      paneId: entry.paneId,
      tabId: entry.tabId,
      hibernated: entry.handle.isHibernated(),
      exemptReason,
      lastActiveAt: app.activeWebviewTimes.get(key) || 0
    })
  }

  // agent 面板无 <webview>，不占配额也不参与休眠裁决；
  // 「运行/待批 Agent 绝不休眠」的白名单语义天然成立，无需额外登记。
  return units
}

/** 活跃（非休眠）单位总数——配额口径 */
export function countActiveWebviews(): number {
  return collectGovernorUnits().filter((u) => !u.hibernated).length
}

/**
 * 按 LRU 执行一次淘汰裁决：把最久未活跃的非豁免单位休眠一枚。
 * 返回本次是否实际执行了休眠（供外层循环决策）；suspendedKey 用于日志。
 */
export async function evictLeastRecentUnit(): Promise<{ evicted: boolean; key?: string; error?: string }> {
  const units = collectGovernorUnits().filter((u) => !u.hibernated && !u.exemptReason)
  if (units.length === 0) return { evicted: false }
  units.sort((a, b) => a.lastActiveAt - b.lastActiveAt)
  const target = units[0]
  try {
    const result = target.ref
      ? await target.ref.suspend()
      : target.handle
        ? await target.handle.suspend()
        : { success: false, error: 'no suspend channel' }
    if (result.success) {
      useAppStore.getState().activeWebviewTimes.delete(target.key)
      // web 温备标签被强休时打标：LRU 救援链见标不被动唤醒，
      // 用户显式激活（webActivateTab 消费标记）才恢复唤醒语义
      if ((target.kind === 'free-web-tab' || target.kind === 'kb-web-tab') && target.paneId && target.tabId) {
        markGovernorHibernatedTab(target.paneId, target.tabId)
      }
      return { evicted: true, key: target.key }
    }
    return { evicted: false, key: target.key, error: result.error }
  } catch (error) {
    return { evicted: false, key: target.key, error: String(error) }
  }
}

/**
 * 容量强制裁决（替代旧 enforceWebviewCapacity 内部实现）：
 * 活动任务（发送中/监控中/辩论中/上传中）期间不动；超过硬上限 8 时按 LRU 淘汰非豁免单位，
 * 每轮淘汰后重新盘点（suspend 期间白名单可能已变化）。
 */
export async function enforceCapacity(): Promise<void> {
  const app = useAppStore.getState()
  const isTaskRunning =
    app.isSending ||
    !!app.monitor?.isMonitoring ||
    app.debateState?.phase === 'running' ||
    app.isUploading
  if (isTaskRunning) return

  // 最多迭代硬上限次，防止异常状态死循环
  for (let guard = 0; guard < WEBVIEW_HARD_CAP; guard += 1) {
    const activeCount = countActiveWebviews()
    if (activeCount <= WEBVIEW_HARD_CAP) return
    const result = await evictLeastRecentUnit()
    if (!result.evicted) return
    console.log(`[Governor] 超硬上限 ${WEBVIEW_HARD_CAP}，休眠非豁免单位: ${result.key}`)
  }
}

let memoryPressureOff: (() => void) | null = null
let processGoneOff: (() => void) | null = null
let pressureInFlight = false
let retiredSweepTimer: ReturnType<typeof setInterval> | null = null
// 清扫重入保护：单枚 suspend 最长 2.5s 且多枚串行，整轮可超 3s 间隔，
// 无保护时两轮并发清扫会并发撕同一批面板（叠加扩大竞态窗口）
let sweepInFlight = false

/**
 * 退休池清扫（7.1 切出预设 15s LRU 卸载）：
 * - 仍在温存期或处于采集热区的面板跳过（热区豁免 = 绝不打断在途采集，冷却自热态结束重新计）；
 * - 超期面板：有 live ref 则先 suspend 落休眠快照（含 URL/草稿），完成后摘除退休池挂载，
 *   实例销毁、WebContents 真卸载；快照留存 panes/preset 中，恢复时按预休眠态还原。
 * 清扫中面板被切回布局的竞态由 collectGovernorUnits 的可见性复核与
 * useWebviewLifecycle 的挂载即休眠自唤醒共同兜底。
 */
async function sweepRetiredPanes(): Promise<void> {
  if (sweepInFlight) return
  sweepInFlight = true
  try {
  const fw = useFreeWorkbenchStore.getState()
  const entries = Object.entries(fw.retiredPanes)
  if (entries.length === 0) return
  const now = Date.now()
  for (const [paneId, entry] of entries) {
    // 复核必须重读实时状态而非函数开头快照：suspend 的 await 窗口（最长 2.5s）内
    // 面板可能已被用户切回 live 布局，用旧快照会把在屏面板误撕成休眠态；
    // 已摘出退休池的条目同理直接跳过。
    const latest = useFreeWorkbenchStore.getState()
    if (latest.panes[paneId]) continue
    if (!latest.retiredPanes[paneId]) continue
    if (entry.pane.type === 'ai' && isAiPaneHot(paneId)) continue
    if (now - entry.retiredAt < RETIRED_PANE_TTL_MS) continue
    const ref = useAppStore.getState().webviewRefs.get(paneId)
    try {
      if (ref && typeof ref.isHibernated === 'function' && !ref.isHibernated()) {
        // suspend 带超时兜底：页面忙循环时 executeJavaScript 可能悬挂，
        // 宁可丢草稿也不能让退休面板常驻泄漏（与 useWebTabLRU 同语义）
        const result = await Promise.race([
          ref.suspend(),
          new Promise<{ success: boolean }>((resolve) =>
            setTimeout(() => resolve({ success: false }), 2500)
          )
        ])
        if (!result.success) {
          console.warn(`[Governor] 退休面板休眠超时，直接摘除挂载: ${paneId}`)
          // suspend 失败/超时意味着快照未写：尽力把 live URL 合并进既有快照，
          // 避免预休眠还原回到平台主页丢会话入口（draft 无从读取只能放弃）
          try {
            const liveUrl = ref.getCurrentUrl()
            if (liveUrl && liveUrl !== 'about:blank') {
              const fwState = useFreeWorkbenchStore.getState()
              const retiredPane = fwState.retiredPanes[paneId]?.pane
              if (retiredPane?.type === 'ai') {
                const prev = retiredPane.hibernatedSnapshot ?? null
                if (!prev?.url) {
                  fwState.commitAiHibernatedSnapshot(paneId, { url: liveUrl, draft: prev?.draft || '' })
                }
              }
            }
          } catch {
            // webview 可能已崩溃，URL 不可得时放弃快照
          }
        }
      }
    } catch {
      // suspend 异常不影响摘除——挂载销毁本身就是更强卸载
    }
    const dropped = useFreeWorkbenchStore.getState().dropRetiredPane(paneId)
    if (dropped) {
      console.log(`[Governor] 退休面板超期卸载: ${paneId}`)
    }
  }
  } finally {
    sweepInFlight = false
  }
}

/**
 * 内存压力消费：按 LRU 连续休眠非豁免单位（含 web 温备标签）。
 * 每次广播收敛一轮（最多淘汰到软上限以下或无非豁免候选）；
 * 主进程持续高压按 30s 节流重复广播，天然形成渐进收敛，不做一次性清空防误伤。
 */
async function handleMemoryPressure(totalMemoryMB: number): Promise<void> {
  if (pressureInFlight) return
  pressureInFlight = true
  try {
    console.warn(`[Governor] 内存压力高水位（${totalMemoryMB}MB），按 LRU 休眠非豁免 webview`)
    for (let guard = 0; guard < WEBVIEW_HARD_CAP; guard += 1) {
      const units = collectGovernorUnits()
      const activeCount = units.filter((u) => !u.hibernated).length
      // 已收敛到软上限内且没有超单进程水位的明显大户时停止：
      // 无法确知单个大户对应哪个单位，保守策略是只要还有非豁免候选就继续收敛一枚
      if (activeCount <= WEBVIEW_SOFT_CAP) break
      const result = await evictLeastRecentUnit()
      if (!result.evicted) break
    }
  } finally {
    pressureInFlight = false
  }
}

/**
 * render-process-gone 联动清理（7.2(2)）：webContentsId 反查 free 监控目标，
 * 进程已死则采集必然终止——直接标 detached 落盘（抢救读取已无对象可读，跳过 readPassive）。
 * 主界面 slot 通道监控的轮询循环按 wcId 比对自行终态化，配额随 WebviewCard 的错误态自然回收。
 */
function handleRenderProcessGone(webContentsId: number): void {
  const app = useAppStore.getState()
  const turn = app.freeMonitor.currentTurn
  if (!turn) return
  for (const [paneId, entry] of Object.entries(turn.panes)) {
    if (entry.webContentsId !== webContentsId) continue
    if (entry.status === 'complete' || entry.status === 'detached' || entry.status === 'timeout') continue
    console.warn(`[Governor] free 监控目标进程崩溃 wcId=${webContentsId} paneId=${paneId}，脱钩收尾`)
    // detachFreePane 内部会尝试再读一次——进程已死读取必失败但不影响落盘收尾
    void app.detachFreePane(paneId).catch(() => undefined)
  }
}

/**
 * 启动 Governor：幂等挂接系统事件。返回清理函数（当前常驻进程生命周期，仅供测试）。
 */
export function initWebviewResourceGovernor(): () => void {
  if (memoryPressureOff) {
    return () => undefined
  }
  memoryPressureOff =
    window.api?.onSystemMemoryPressure?.((payload) => {
      void handleMemoryPressure(payload.totalMemoryMB)
    }) ?? null
  processGoneOff =
    window.api?.onSystemRenderProcessGone?.((payload) => {
      handleRenderProcessGone(payload.webContentsId)
    }) ?? null
  if (!retiredSweepTimer) {
    retiredSweepTimer = setInterval(() => {
      void sweepRetiredPanes().catch(() => undefined)
    }, RETIRED_SWEEP_INTERVAL_MS)
  }
  return () => {
    memoryPressureOff?.()
    processGoneOff?.()
    memoryPressureOff = null
    processGoneOff = null
    if (retiredSweepTimer) {
      clearInterval(retiredSweepTimer)
      retiredSweepTimer = null
    }
  }
}

/** 登记/注销 free web 面板标签实例（useWebTabLRU 经 handle 注册时同步） */
export function registerWebTab(paneId: string, tabId: string, handle: FreeWebTabViewHandle): void {
  tabRegistry.set(`${paneId}::${tabId}`, { paneId, tabId, handle })
}

export function unregisterWebTab(paneId: string, tabId: string): void {
  tabRegistry.delete(`${paneId}::${tabId}`)
}

/** 读取已登记的 web 标签实例句柄（回页批量唤醒等治理入口用）；未登记返回 undefined */
export function getWebTabHandle(paneId: string, tabId: string): FreeWebTabViewHandle | undefined {
  return tabRegistry.get(`${paneId}::${tabId}`)?.handle
}

/**
 * 恢复入场裁决：给定一组「准备恢复 ai 面板」的 paneId（按布局序），
 * 返回应以预休眠快照态还原的 paneId 集合（超硬上限部分）。
 * 活跃数已接近硬上限时从尾部开始预休眠（尾部通常是非焦点窗）。
 */
export function planRestoreAdmission(paneIds: string[]): Set<string> {
  const overflow = new Set<string>()
  if (paneIds.length === 0) return overflow
  const currentActive = countActiveWebviews()
  const room = Math.max(0, WEBVIEW_HARD_CAP - currentActive)
  if (paneIds.length <= room) return overflow
  // 后到的 paneId 优先预休眠（列表按布局阅读序，尾部视觉优先级低）
  for (let i = paneIds.length - 1; i >= room; i -= 1) {
    overflow.add(paneIds[i])
  }
  return overflow
}

/**
 * dom-ready 自动唤醒门禁（预休眠快照态挂载后）：硬上限内有空位放行，
 * 否则保持休眠等待用户点击——点击唤醒是显式用户意图，不受本门禁限制。
 */
export function admitAutoResume(): boolean {
  return countActiveWebviews() < WEBVIEW_HARD_CAP
}
