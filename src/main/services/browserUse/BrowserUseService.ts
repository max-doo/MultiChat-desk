/**
 * BrowserUseService — browser-use 主进程单例。
 *
 * 管理目标 pane、面板创建仲裁、DOM 快照与动作、overlay 演出、下载拦截和域名授权。
 * snapshot/navigate/scroll 后重索引；click/type 仅在 DOM 哈希变化时递增
 * snapshotId，同一代际内允许连续动作；过期 snapshotId 一律拒绝。
 *
 * 详细契约见 docs/agent/browser-use-impl-contract.md。
 */

import { mkdirSync } from 'fs'
import { basename } from 'path'
import electron from 'electron'
import type { WebContents } from 'electron'

// electron 是 CJS 模块：esbuild 打包（验证 harness）下命名导入不可用，
// 经默认导入解构兼容两种加载形态。
const electronWebContents = electron.webContents
import { buildSerializerExpression, SCOPE_RESOLVER_SCRIPT } from './domSerializer'
import type { DomSnapshot, PdfSnapshotInfo, SerializedElement } from './serializerTypes'
import { DomainGrantRegistry, domainKeyOfUrl } from './domainGrants'
import { detectConsequentialAction } from './consequentialActions'
import { registerBrowserPermissionHooks } from '../PermissionEngine'
import { safeFileName, uniquePath } from '../workbenchDownloadService'
import { hasActiveNativeDownloadContext } from '../ImageDownloadService'
import { automationService } from '../AutomationService'
import { authWallSelectors } from '../../../shared/config/selectors'
import { generateGetLatestResponseScript, generateMindmapPageStateScript } from '../../../shared/utils/webviewScripts'
import {
  PDF_FETCH_TIMEOUT_MS,
  PDF_PAGE_PROBE_SCRIPT,
  PdfNotPdfError,
  extractPdfUrlFromViewer,
  fetchPdfBytes,
  inspectPdf,
  isLikelyPdfUrl,
  readPdfOutline,
  readPdfPages,
  type PdfInspection,
  type PdfOutlineEntry
} from './pdfContent'

export type BrowserPaneKind = 'browser' | 'ai'
export type BrowserSurface = 'workbench' | 'free'

export interface BrowserPaneMeta {
  kind?: BrowserPaneKind
  surface?: BrowserSurface
  label?: string
  platformId?: string
}

export interface BrowserPaneInfo {
  paneId: string
  wcId: number
  url: string
  kind: BrowserPaneKind
  surface: BrowserSurface
  label?: string
  platformId?: string
}

export interface BrowserWaitForOptions {
  timeSeconds?: number
  text?: string
  textGone?: string
  untilStable?: boolean
  stableMs?: number
  signal?: AbortSignal
}

export interface BrowserWaitForOutcome {
  success: boolean
  matched: boolean
  reason: 'time' | 'text' | 'textGone' | 'stable' | 'stable-unchanged' | 'timeout' | 'aborted' | 'error'
  elapsedMs: number
  changed?: boolean
  error?: string
}

export interface BrowserDownloadSavedItem {
  fileName: string
  savePath: string
  url: string
  totalBytes: number
  receivedBytes: number
}

export interface OpenAiPaneResult {
  ok: boolean
  paneId?: string
  wcId?: number
  reused?: boolean
  url?: string
  error?: string
}

export interface ReadAiPaneReplyResult {
  ok: boolean
  wcId?: number
  paneId?: string
  platformId?: string
  label?: string
  url?: string
  title?: string
  busy?: boolean
  reply?: string
  usedFallback?: boolean
  error?: string
}

interface ControlledDownloadCtx {
  dir: string
  completed: BrowserDownloadSavedItem[]
  errors: string[]
  inFlight: number
  triggered: boolean
  waiters: Array<() => void>
}

interface PaneEntry {
  paneId: string
  wcId: number
  url: string
  wc: WebContents
  kind: BrowserPaneKind
  surface: BrowserSurface
  label?: string
  platformId?: string
  /** 用户最近关注时间：首次登记时初始化，webContents focus 事件刷新。
   *  多存活目标时文档工作台工作面据此选择用户正在看的那个网页 */
  attentionAt: number
}

interface SnapshotCacheEntry {
  snapshotId: number
  url: string
  hash: string
  elements: SerializedElement[]
  page: number
  totalPages: number
  pdf?: PdfSnapshotInfo
}

interface PdfCacheEntry {
  /** 首次解析使用的 URL（重定向前的原始地址）。 */
  url: string
  /** 实际响应地址；同一 PDF 的两种地址都命中缓存。 */
  finalUrl: string
  bytes: Uint8Array
  inspection: PdfInspection
  pageTexts: Map<number, string>
  outline?: PdfOutlineEntry[]
  outlineLoaded: boolean
}

interface PdfUrlResolution {
  url: string
  /** 顶层页面本身是 PDF；false 表示 HTML 页面里内嵌的 PDF。 */
  topLevel: boolean
  /** viewer/embed 等强信号；弱 URL 信号在响应不是 PDF 时回退 DOM 快照。 */
  strong: boolean
  source: 'viewer' | 'url' | 'title' | 'probe' | 'embed'
}

export interface BrowserPdfReadOptions {
  pages?: string
  maxChars?: number
  mode?: 'text' | 'outline'
}

export interface BrowserPdfReadData {
  mode: 'text' | 'outline'
  title: string
  url: string
  numPages: number
  hasTextLayer: boolean
  pages: Array<{ page: number; text: string; truncated?: boolean }>
  chars: number
  truncated: boolean
  nextPage: number | null
  outline: PdfOutlineEntry[]
  outlineAvailable: boolean
  cached: boolean
}

export type BrowserPdfReadOutcome =
  | { success: true; data: BrowserPdfReadData }
  | { success: false; error: string }

export interface BrowserActionTarget {
  wcId: number
  paneId: string
  wc: WebContents
  kind: BrowserPaneKind
  label?: string
  platformId?: string
}

export type TargetResolution =
  | { ok: true; target: BrowserActionTarget; created: boolean }
  | { ok: false; error: string }

/** open-url（CLI/外部脚本打开网址）仲裁结果。 */
export interface BrowserOpenUrlResult {
  ok: boolean
  /** true 表示命中既有同 URL 标签只做激活（含唤醒），false 表示新开了标签/面板。 */
  reused?: boolean
  error?: string
  code?: string
}

export interface BrowserUseServiceDeps {
  /** electron-store 兼容存储（域名授权持久化）。 */
  store: { get(key: string): unknown; set(key: string, value: unknown): void }
  /** 主窗口 webContents 访问器（演出广播与面板创建仲裁的唯一通道）。 */
  getMainWindowWebContents: () => WebContents | null
}

const PANE_CREATE_TIMEOUT_MS = 8000
const NAVIGATE_TIMEOUT_MS = 15000
const OVERLAY_IDLE_MS = 500

/**
 * 浏览器面板归属面判定。paneId 是跨进程契约：
 * 文档工作台槽位固定 `kb-browser-{slotId}`（渲染层 kbBrowserSlotStore）；
 * 编辑区网页标签固定 `kb-browser-editor`（workbenchWebTabStore/EDITOR_BROWSER_PANE_KEY）——
 * 同属文档工作台工作面，其余 paneId 为自由工作台面板。
 * 浏览器操作必须落在用户可见的工作面上——静默接管非前台模式的后台面板
 * 违背契约「可见操作 + 遮罩接管」的核心意图，目标解析按活动面过滤。
 */
function surfaceOfPane(paneId: string): BrowserSurface {
  return paneId.startsWith('kb-browser-') ? 'workbench' : 'free'
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * CDP 命令与页面求值的硬超时防御：目标页面在导航/崩溃/卡死边缘时，
 * debugger.sendCommand 与 executeJavaScript 都可能永不 resolve（长链操作后的
 * 长链操作后的 mouseWheel 即属此类）。任何一步超时按失败处理并走降级路径，
 * 绝不能让单个动作无限悬挂 Agent 的工具调用。
 */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

// FNV-1a 64 位（BigInt 实现，长度参与输出）：DOM 变化判据的哈希强度升级，djb2 32 位理论可碰撞。
function hashText(text: string): string {
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i))
    hash = (hash * prime) & mask
  }
  return hash.toString(36) + ':' + text.length
}

/** 页面内坐标测量：把元素 rect 换算到顶层视口坐标系（同源 iframe 链逐层累加）。 */
const MEASURE_HELPER_SCRIPT = String.raw`
function browserUseMeasureInTopViewport(el) {
  var rect = el.getBoundingClientRect()
  var x = rect.left
  var y = rect.top
  var win = el.ownerDocument && el.ownerDocument.defaultView
  var depth = 0
  while (win && win.frameElement && depth < 10) {
    try {
      var fr = win.frameElement.getBoundingClientRect()
      x += fr.left + (win.frameElement.clientLeft || 0)
      y += fr.top + (win.frameElement.clientTop || 0)
    } catch (e) { break }
    win = win.parent
    depth++
  }
  return { x: x, y: y, width: rect.width, height: rect.height }
}
`

/** 定位 + scrollIntoView + 顶层视口坐标重测量。 */
function buildLocateExpression(meta: SerializedElement): string {
  return (
    '(function(){' +
    SCOPE_RESOLVER_SCRIPT +
    MEASURE_HELPER_SCRIPT +
    'var meta=' + JSON.stringify(meta) + ';' +
    'var el=resolveBrowserUseElement(meta);' +
    'if(!el||!el.isConnected)return{found:false};' +
    'try{el.scrollIntoView({block:"center",inline:"center",behavior:"instant"})}catch(e){try{el.scrollIntoView()}catch(e2){}}' +
    'var m=browserUseMeasureInTopViewport(el);' +
    'var tag=el.tagName?el.tagName.toLowerCase():"";' +
    'var fp=["checked"in el?String(el.checked):"","value"in el?String(el.value).slice(0,80):"",el.getAttribute("aria-expanded")||"",el.getAttribute("aria-selected")||"",String(el.className).slice(0,120)].join("|");' +
    'fp+="|"+(el.getAttribute("aria-checked")||"")+"|"+(el.getAttribute("aria-pressed")||"")+"|"+(el.getAttribute("data-state")||"");' +
    'return{' +
    'found:true,' +
    'cx:m.x+m.width/2,cy:m.y+m.height/2,' +
    'x:m.x,y:m.y,width:m.width,height:m.height,' +
    'vw:window.innerWidth,vh:window.innerHeight,' +
    'tag:tag,' +
    'stateFp:fp,' +
    'isInput:tag==="input"||tag==="textarea",' +
    'isContentEditable:el.isContentEditable===true' +
    '};})()'
  )
}

/** 动作后元素状态指纹复测（与 locate 内同一配方），供「文本未变但状态已变」判定。 */
function buildStateFingerprintExpression(meta: SerializedElement): string {
  return (
    '(function(){' +
    SCOPE_RESOLVER_SCRIPT +
    'var meta=' + JSON.stringify(meta) + ';' +
    'var el=resolveBrowserUseElement(meta);' +
    'if(!el||!el.isConnected)return{fp:null};' +
    'var fp=["checked"in el?String(el.checked):"","value"in el?String(el.value).slice(0,80):"",el.getAttribute("aria-expanded")||"",el.getAttribute("aria-selected")||"",String(el.className).slice(0,120)].join("|");' +
    'fp+="|"+(el.getAttribute("aria-checked")||"")+"|"+(el.getAttribute("aria-pressed")||"")+"|"+(el.getAttribute("data-state")||"");' +
    'return{fp:fp};' +
    '})()'
  )
}

interface LocateResult {
  found: boolean
  cx?: number
  cy?: number
  x?: number
  y?: number
  width?: number
  height?: number
  vw?: number
  vh?: number
  tag?: string
  stateFp?: string
  isInput?: boolean
  isContentEditable?: boolean
}

/** 读回元素当前文本值（input/textarea 取 value，其余取 innerText/textContent）。 */
function buildReadbackExpression(meta: SerializedElement): string {
  return (
    '(function(){' +
    SCOPE_RESOLVER_SCRIPT +
    'var meta=' + JSON.stringify(meta) + ';' +
    'var el=resolveBrowserUseElement(meta);' +
    'if(!el||!el.isConnected)return{found:false,value:""};' +
    'var v="";' +
    'try{if(el.value!==undefined&&el.value!==null)v=String(el.value);else v=el.innerText||el.textContent||""}catch(e){}' +
    'return{found:true,value:v};})()'
  )
}

/**
 * 输入降级层二的页面内脚本：execCommand 链。
 * 受控框架（ProseMirror 等）能感知 execCommand 输入，是 Input.insertText 失败后的首选降级。
 */
function buildExecCommandTypeExpression(meta: SerializedElement, text: string, clear: boolean): string {
  return (
    '(function(){' +
    SCOPE_RESOLVER_SCRIPT +
    'var meta=' + JSON.stringify(meta) + ';' +
    'var text=' + JSON.stringify(text) + ';' +
    'var el=resolveBrowserUseElement(meta);' +
    'if(!el||!el.isConnected)return{done:false,step:"resolve"};' +
    'try{el.focus()}catch(e){}' +
    (clear
      ? 'try{if(el.select)el.select();else if(document.execCommand)document.execCommand("selectAll",false,null)}catch(e){}' +
        'try{if(document.execCommand)document.execCommand("delete",false,null)}catch(e){}'
      : '') +
    'var ok=false;' +
    'try{ok=document.execCommand?document.execCommand("insertText",false,text):false}catch(e){ok=false}' +
    'return{done:ok,step:"execCommand"};})()'
  )
}

/**
 * 输入降级层三：值注入 + InputEvent 受控组件握手链。
 * 与 webviewScripts.ts buildTextareaInputScript 的 doubao/qwen/deepseek 分支同源：
 * beforeinput → 原生 setter → input/change → compositionend，供 React/Semi/AntD 同步内部状态。
 * clear=false 时在光标位置（selectionStart/End）插入而非整体替换。
 */
function buildValueInjectionTypeExpression(meta: SerializedElement, text: string, clear: boolean): string {
  return (
    '(function(){' +
    SCOPE_RESOLVER_SCRIPT +
    'var meta=' + JSON.stringify(meta) + ';' +
    'var text=' + JSON.stringify(text) + ';' +
    'var el=resolveBrowserUseElement(meta);' +
    'if(!el||!el.isConnected)return{done:false,step:"resolve"};' +
    'try{el.focus()}catch(e){}' +
    'var tag=el.tagName?el.tagName.toLowerCase():"";' +
    'if(tag==="input"||tag==="textarea"){' +
    'var proto=tag==="textarea"?window.HTMLTextAreaElement.prototype:window.HTMLInputElement.prototype;' +
    'var setter=Object.getOwnPropertyDescriptor(proto,"value");' +
    'var finalText=text;' +
    (clear
      ? ''
      : 'try{' +
        'var cur=String(el.value||"");' +
        'var s=typeof el.selectionStart==="number"?el.selectionStart:cur.length;' +
        'var e2=typeof el.selectionEnd==="number"?el.selectionEnd:cur.length;' +
        'finalText=cur.slice(0,s)+text+cur.slice(e2);' +
        '}catch(e){}' +
        'try{el.select()}catch(e){}') +
    'try{el.dispatchEvent(new InputEvent("beforeinput",{bubbles:true,cancelable:true,data:text,inputType:"insertText"}))}catch(e){}' +
    'try{' +
    'if(setter&&setter.set)setter.set.call(el,finalText);else el.value=finalText;' +
    '}catch(e){try{el.value=finalText}catch(e2){}}' +
    'try{el.dispatchEvent(new InputEvent("input",{bubbles:true,cancelable:false,data:text,inputType:"insertText"}))}catch(e){try{el.dispatchEvent(new Event("input",{bubbles:true}))}catch(e2){}}' +
    'try{el.dispatchEvent(new Event("change",{bubbles:true}))}catch(e){}' +
    'try{el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:text}))}catch(e){}' +
    'return{done:true,step:"value-injection"};' +
    '}' +
    'if(el.isContentEditable){' +
    'try{' +
    (clear ? 'el.textContent=""' : '') +
    'el.textContent=' + (clear ? 'text' : '(el.textContent||"")+text') + ';' +
    'el.dispatchEvent(new InputEvent("beforeinput",{bubbles:true,cancelable:true,data:text,inputType:"insertText"}));' +
    'el.dispatchEvent(new InputEvent("input",{bubbles:true,cancelable:false,data:text,inputType:"insertText"}));' +
    'el.dispatchEvent(new Event("change",{bubbles:true}));' +
    '}catch(e){}' +
    'return{done:true,step:"value-injection"};' +
    '}' +
    'return{done:false,step:"unsupported-element"};})()'
  )
}

/** el.click() 兜底（坐标注入无 DOM 响应时的降级路径）。 */
function buildElementClickExpression(meta: SerializedElement): string {
  return (
    '(function(){' +
    SCOPE_RESOLVER_SCRIPT +
    'var meta=' + JSON.stringify(meta) + ';' +
    'var el=resolveBrowserUseElement(meta);' +
    'if(!el||!el.isConnected)return{done:false};' +
    'try{el.click();return{done:true}}catch(e){return{done:false,error:String(e&&e.message||e)}}' +
    '})()'
  )
}

function normalizeForCompare(value: string): string {
  return (value || '').replace(/\u200B/g, '').replace(/\s+/g, ' ').trim()
}

export class BrowserUseService {
  private panes = new Map<number, PaneEntry>()
  private snapshots = new Map<number, SnapshotCacheEntry>()
  /** wcId → 当前 PDF 字节/文本缓存；导航或面板销毁时清理。 */
  private pdfCache = new Map<number, PdfCacheEntry>()
  private lastTargetWcId: number | null = null
  private pendingPaneCreates = new Map<
    string,
    { resolve: (value: { paneId: string; wcId: number }) => void; timer: NodeJS.Timeout }
  >()
  /** open-url 仲裁在途请求：requestId → resolve/timer，回执经 handleOpenUrlResult 分发。 */
  private pendingOpenUrl = new Map<
    string,
    { resolve: (value: BrowserOpenUrlResult) => void; timer: NodeJS.Timeout }
  >()
  /** open-ai-pane 仲裁在途请求：requestId → resolve/timer，回执经 handleAiPaneOpened 分发。 */
  private pendingOpenAiPane = new Map<
    string,
    { resolve: (value: OpenAiPaneResult) => void; timer: NodeJS.Timeout }
  >()
  /** wcId → overlay 活跃截止时间戳；动作演出心跳。 */
  private overlayUntil = new Map<number, number>()
  private overlayTimers = new Map<number, NodeJS.Timeout>()
  /** 下载拦截缓冲：wcId → 结构化说明列表，动作返回时读取并清空。 */
  private downloadNotices = new Map<number, Array<{ fileName: string; url: string; totalBytes: number }>>()
  /** 受控文件下载上下文：wcId → 落盘追踪（仅 browser_click expectDownload=true 时启用）。 */
  private controlledDownloads = new Map<number, ControlledDownloadCtx>()
  private downloadHookInstalled = false
  private grants: DomainGrantRegistry

  constructor(private readonly deps: BrowserUseServiceDeps) {
    this.grants = new DomainGrantRegistry({
      get: (key) => deps.store.get(key) as never,
      set: (key, value) => deps.store.set(key, value)
    })
    registerBrowserPermissionHooks({
      resolve: (toolName, args) => this.buildPermissionVerdict(toolName, args),
      record: (toolName, args, decision) => this.recordGrantDecision(toolName, args, decision)
    })
  }

  // ───────────────────────────── 目标注册表 ─────────────────────────────

  public registerPane(paneId: string, wcId: number, url: string, meta?: BrowserPaneMeta): { ok: boolean; error?: string } {
    const wc = electronWebContents.fromId(wcId)
    if (!wc || wc.isDestroyed()) {
      return { ok: false, error: `webContents ${wcId} 不存在或已销毁` }
    }
    const kind: BrowserPaneKind = meta?.kind === 'ai' ? 'ai' : 'browser'
    const surface: BrowserSurface =
      meta?.surface === 'workbench' || meta?.surface === 'free' ? meta.surface : surfaceOfPane(paneId)
    const label = meta?.label?.trim() || undefined
    const platformId = meta?.platformId?.trim() || undefined

    const existing = this.panes.get(wcId)
    if (existing) {
      existing.paneId = paneId
      existing.url = url || existing.url
      existing.kind = kind
      existing.surface = surface
      existing.label = label
      existing.platformId = platformId
      // D6：宿主重建重挂载场景重播当前 overlay 状态，避免「无遮罩幽灵指针」撕裂态。
      // 首次注册不广播（初始必为 inactive，无信息增量）。
      this.sendToMainWindow('browseruse:overlay-state', { wcId, active: this.isOverlayActive(wcId) })
      return { ok: true }
    }
    const entry: PaneEntry = { paneId, wcId, url, wc, kind, surface, label, platformId, attentionAt: Date.now() }
    this.panes.set(wcId, entry)
    wc.on('destroyed', () => this.unregisterPane(wcId))
    this.ensureAttentionHook(wcId, wc)
    const syncUrl = (): void => {
      const current = this.panes.get(wcId)
      if (!current || wc.isDestroyed()) return
      try {
        const next = wc.getURL()
        if (next) {
          if (next !== current.url) this.pdfCache.delete(wcId)
          current.url = next
        }
      } catch {
        /* destroyed race */
      }
    }
    wc.on('did-navigate', syncUrl)
    wc.on('did-navigate-in-page', syncUrl)
    this.ensureDownloadHook(wc)
    return { ok: true }
  }

  public unregisterPane(wcId: number): void {
    // 先释放 debugger：releaseDebugger 依赖 panes 表查 wc，先删会使 detach 成为死代码
    this.releaseDebugger(wcId)
    this.panes.delete(wcId)
    this.snapshots.delete(wcId)
    this.pdfCache.delete(wcId)
    this.downloadNotices.delete(wcId)
    if (this.lastTargetWcId === wcId) this.lastTargetWcId = null
    const timer = this.overlayTimers.get(wcId)
    if (timer) clearTimeout(timer)
    this.overlayTimers.delete(wcId)
    this.overlayUntil.delete(wcId)
  }

  /** 当前活动工作面（persisted productMode）。非两种工作台形态时返回 null（browser 工具不可用）。 */
  private activeSurface(): BrowserSurface | null {
    const mode = this.deps.store.get('productMode')
    if (mode === 'workbench') return 'workbench'
    if (mode === 'free_workbench') return 'free'
    return null
  }

  /** 过滤到活动工作面的面板清单（browser_tabs 用）。传 false 返回全部（调试用）。 */
  public listPanes(activeSurfaceOnly = true): BrowserPaneInfo[] {
    const surface = this.activeSurface()
    return [...this.panes.values()]
      .filter((entry) => !activeSurfaceOnly || entry.surface === surface)
      .map((entry) => ({
        paneId: entry.paneId,
        wcId: entry.wcId,
        url: entry.url,
        kind: entry.kind,
        surface: entry.surface,
        ...(entry.label ? { label: entry.label } : {}),
        ...(entry.platformId ? { platformId: entry.platformId } : {})
      }))
  }

  /** 面板实时元数据（browser_tabs 用）：标题 + 视口尺寸。读取失败降级为空值。 */
  public async describePane(wcId: number): Promise<{ title: string; viewport: string }> {
    const entry = this.panes.get(wcId)
    if (!entry || entry.wc.isDestroyed()) return { title: '', viewport: '' }
    let title = ''
    try {
      title = entry.wc.getTitle() || ''
    } catch {
      /* destroyed race */
    }
    const size = await this.evaluateInPage<{ vw?: number; vh?: number }>(
      entry.wc,
      '(function(){return{vw:window.innerWidth,vh:window.innerHeight}})()'
    )
    const viewport = size?.vw && size?.vh ? `${size.vw}x${size.vh}` : ''
    return { title, viewport }
  }

  // ───────────────────────────── 面板创建仲裁 ─────────────────────────────

  // ─────────────────────── open-url 仲裁（CLI/外部脚本入口） ───────────────────────
  //
  // 语义与 browseruse:create-pane 的 Agent 链路刻意分开：create-pane 面向
  // Agent 的「给我一个可操作面板」，open-url 面向外部调用方的「把这个网址
  // 在用户可见的应用内浏览器中打开」。同 URL 复用（含休眠标签唤醒）与新开
  // 的取舍都在渲染层做——只有渲染层持有休眠/未登记标签的完整状态。

  /** open-url 回执（ipc 通道转调）。 */
  public handleOpenUrlResult(payload: { requestId: string; reused?: boolean; error?: string; code?: string }): void {
    const pending = this.pendingOpenUrl.get(payload.requestId)
    if (!pending) return
    this.pendingOpenUrl.delete(payload.requestId)
    clearTimeout(pending.timer)
    if (payload.error) {
      pending.resolve({ ok: false, error: payload.error, code: payload.code })
      return
    }
    pending.resolve({ ok: true, reused: payload.reused === true })
  }

  /**
   * 请求渲染层在应用内浏览器打开 url。
   * 返回 ok:false 时调用方应回退系统浏览器（daemon CLI 的降级链依赖准确的失败信号）。
   */
  public openUrlInPane(url: string, forceNewTab: boolean): Promise<BrowserOpenUrlResult> {
    const mainWc = this.deps.getMainWindowWebContents()
    if (!mainWc || mainWc.isDestroyed()) {
      return Promise.resolve({ ok: false, error: '主窗口未就绪', code: 'NO_MAIN_WINDOW' })
    }
    const requestId = `ou-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingOpenUrl.delete(requestId)
        resolve({ ok: false, error: '渲染层未应答（当前模式可能不支持应用内浏览器）', code: 'OPEN_URL_TIMEOUT' })
      }, PANE_CREATE_TIMEOUT_MS)
      this.pendingOpenUrl.set(requestId, { resolve, timer })
      try {
        mainWc.send('browseruse:open-url', { requestId, url, forceNewTab })
      } catch {
        clearTimeout(timer)
        this.pendingOpenUrl.delete(requestId)
        resolve({ ok: false, error: '主窗口消息发送失败', code: 'NO_MAIN_WINDOW' })
      }
    })
  }

  /** open-ai-pane 回执（ipc 通道转调）。 */
  public handleAiPaneOpened(payload: {
    requestId: string
    paneId?: string
    wcId?: number
    reused?: boolean
    error?: string
  }): void {
    const pending = this.pendingOpenAiPane.get(payload.requestId)
    if (!pending) return
    this.pendingOpenAiPane.delete(payload.requestId)
    clearTimeout(pending.timer)
    if (payload.error || typeof payload.wcId !== 'number' || payload.wcId <= 0) {
      pending.resolve({
        ok: false,
        paneId: payload.paneId,
        error: payload.error || '打开 AI 面板失败'
      })
      return
    }
    pending.resolve({
      ok: true,
      paneId: payload.paneId ?? '',
      wcId: payload.wcId,
      reused: payload.reused === true
    })
  }

  /**
   * 请求渲染层在当前工作台打开/多开指定平台的前台 Web AI 面板。
   * 拿到 wcId 后等待注册表就绪，如传入 url 则按同站校验导航。
   */
  public async openAiPane(
    platform: string,
    options?: { url?: string; newPane?: boolean }
  ): Promise<OpenAiPaneResult> {
    const surface = this.activeSurface()
    if (!surface) {
      return { ok: false, error: '当前不在文档工作台或自由工作台模式，无法打开前台 AI 面板' }
    }
    const mainWc = this.deps.getMainWindowWebContents()
    if (!mainWc || mainWc.isDestroyed()) {
      return { ok: false, error: '主窗口未就绪' }
    }
    const targetUrl = typeof options?.url === 'string' && options.url.trim() ? options.url.trim() : undefined
    if (targetUrl && !/^https?:\/\//i.test(targetUrl)) {
      return { ok: false, error: '仅支持 http/https 协议的会话 URL' }
    }

    const requestId = `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const opened = await new Promise<OpenAiPaneResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingOpenAiPane.delete(requestId)
        resolve({ ok: false, error: '渲染层响应打开 AI 面板超时' })
      }, 10_000)
      this.pendingOpenAiPane.set(requestId, { resolve, timer })
      try {
        mainWc.send('browseruse:open-ai-pane', {
          requestId,
          platform,
          url: targetUrl,
          newPane: options?.newPane === true
        })
      } catch {
        clearTimeout(timer)
        this.pendingOpenAiPane.delete(requestId)
        resolve({ ok: false, error: '主窗口消息发送失败' })
      }
    })

    if (!opened.ok || typeof opened.wcId !== 'number') {
      return opened
    }

    const deadline = Date.now() + 4000
    let entry = this.panes.get(opened.wcId)
    while (!entry && Date.now() < deadline) {
      await sleep(120)
      entry = this.panes.get(opened.wcId)
    }
    if (!entry || entry.wc.isDestroyed()) {
      return { ok: false, paneId: opened.paneId, error: 'AI 面板已打开但注册超时，请重试' }
    }

    const actionTarget: BrowserActionTarget = {
      wcId: entry.wcId,
      paneId: entry.paneId,
      wc: entry.wc,
      kind: entry.kind,
      label: entry.label,
      platformId: entry.platformId
    }

    if (targetUrl) {
      const normalize = (raw: string): string => {
        try {
          const u = new URL(raw)
          return u.origin + u.pathname
        } catch {
          return raw
        }
      }
      const currentUrl = (() => {
        try {
          return entry.wc.getURL() || entry.url
        } catch {
          return entry.url
        }
      })()
      if (normalize(currentUrl) !== normalize(targetUrl)) {
        const nav = await this.navigateTo(actionTarget, targetUrl)
        if (!nav.success) {
          return {
            ok: false,
            paneId: entry.paneId,
            wcId: entry.wcId,
            reused: opened.reused,
            error: nav.error || '打开目标会话 URL 失败'
          }
        }
      } else if (entry.wc.isLoading()) {
        await this.waitNavigationSettled(actionTarget, targetUrl)
      }
    } else if (!opened.reused && entry.wc.isLoading()) {
      await this.waitNavigationSettled(actionTarget, entry.url)
    }

    this.noteTargetUsed(entry.wcId)
    const finalUrl = (() => {
      try {
        return entry.wc.getURL() || entry.url
      } catch {
        return entry.url
      }
    })()
    return {
      ok: true,
      paneId: entry.paneId,
      wcId: entry.wcId,
      reused: opened.reused,
      url: finalUrl
    }
  }

  /** 读取前台 Web AI 面板的最新完整回复（使用平台选择器 + 停止按钮状态探测）。 */
  public async readAiPaneLatestReply(explicitWcId?: number): Promise<ReadAiPaneReplyResult> {
    const surface = this.activeSurface()
    if (!surface) {
      return { ok: false, error: '当前不在文档工作台或自由工作台模式，无法读取前台 AI 面板' }
    }

    let entry: PaneEntry | undefined
    if (typeof explicitWcId === 'number') {
      const found = this.panes.get(explicitWcId)
      if (!found || found.wc.isDestroyed()) {
        return { ok: false, error: `指定的 wcId ${explicitWcId} 不存在或已销毁` }
      }
      if (found.surface !== surface) {
        return { ok: false, error: `wcId ${explicitWcId} 不在当前活动工作面，不可读取` }
      }
      if (found.kind !== 'ai') {
        return { ok: false, error: `wcId ${explicitWcId} 是普通浏览器面板，非网页 AI 面板；请改用 browser_snapshot` }
      }
      entry = found
    } else {
      if (this.lastTargetWcId !== null) {
        const last = this.panes.get(this.lastTargetWcId)
        if (last && !last.wc.isDestroyed() && last.surface === surface && last.kind === 'ai') {
          entry = last
        }
      }
      if (!entry) {
        const aiEntries = [...this.panes.values()].filter(
          (item) => item.surface === surface && item.kind === 'ai' && !item.wc.isDestroyed()
        )
        if (aiEntries.length === 1) {
          entry = aiEntries[0]
        } else if (aiEntries.length === 0) {
          return { ok: false, error: '当前工作台没有已打开的网页 AI 面板，可先调用 webai_open 打开' }
        } else {
          const listing = aiEntries
            .map((item) => `wcId=${item.wcId}（${item.label || item.platformId || item.paneId}，${item.url}）`)
            .join('；')
          return {
            ok: false,
            error: `存在 ${aiEntries.length} 个网页 AI 面板，请传入 wcId 参数明确指定（${listing}）；或先调用 webai_list_panes`
          }
        }
      }
    }

    this.noteTargetUsed(entry.wcId)
    const platformId = entry.platformId || ''
    const url = this.paneUrl(entry)
    const title = this.paneTitle(entry)

    try {
      const selectors = platformId ? await automationService.getPlatformSelectors(platformId) : undefined
      if (selectors && selectors.messageContainer?.length) {
        const [stateRes, replyRes] = await Promise.all([
          withTimeout(
            entry.wc.executeJavaScript(generateMindmapPageStateScript(selectors, platformId, authWallSelectors), true) as Promise<{
              ready?: boolean
              busy?: boolean
            }>,
            8000,
            'AI 面板状态检测'
          ).catch(() => null),
          withTimeout(
            entry.wc.executeJavaScript(generateGetLatestResponseScript(selectors, true), true) as Promise<string>,
            10_000,
            'AI 面板回复提取'
          )
        ])
        return {
          ok: true,
          wcId: entry.wcId,
          paneId: entry.paneId,
          platformId,
          label: entry.label,
          url,
          title,
          busy: stateRes?.busy === true,
          reply: typeof replyRes === 'string' ? replyRes.trim() : '',
          usedFallback: false
        }
      }

      const fallbackText = await this.evaluateInPage<string>(
        entry.wc,
        '(function(){return (document.body&&(document.body.innerText||document.body.textContent))||""})()'
      )
      return {
        ok: true,
        wcId: entry.wcId,
        paneId: entry.paneId,
        platformId,
        label: entry.label,
        url,
        title,
        busy: false,
        reply: typeof fallbackText === 'string' ? fallbackText.trim() : '',
        usedFallback: true
      }
    } catch (error) {
      return {
        ok: false,
        wcId: entry.wcId,
        paneId: entry.paneId,
        error: `读取前台 AI 面板回复失败: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  /** pane-created 回执（ipcHandlers 通道转调）。 */
  public handlePaneCreated(payload: { requestId: string; paneId?: string; wcId?: number; error?: string }): void {
    const pending = this.pendingPaneCreates.get(payload.requestId)
    if (!pending) return
    this.pendingPaneCreates.delete(payload.requestId)
    clearTimeout(pending.timer)
    if (payload.error || typeof payload.wcId !== 'number') {
      pending.resolve({ paneId: '', wcId: -1 })
      return
    }
    pending.resolve({ paneId: payload.paneId ?? '', wcId: payload.wcId })
  }

  private requestCreatePane(initialUrl?: string): Promise<{ paneId: string; wcId: number } | null> {
    const mainWc = this.deps.getMainWindowWebContents()
    if (!mainWc || mainWc.isDestroyed()) return Promise.resolve(null)
    const requestId = `bu-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingPaneCreates.delete(requestId)
        resolve(null)
      }, PANE_CREATE_TIMEOUT_MS)
      this.pendingPaneCreates.set(requestId, {
        resolve: (value) => resolve(value.wcId > 0 ? value : null),
        timer
      })
      try {
        mainWc.send('browseruse:create-pane', { requestId, url: initialUrl })
      } catch {
        clearTimeout(timer)
        this.pendingPaneCreates.delete(requestId)
        resolve(null)
      }
    })
  }

  /**
   * 目标解析顺序：
   * 显式 wcId → 上次操作目标 → 唯一现存浏览器面板 → 多浏览器面板消歧/报错 → 无浏览器面板时引导 AI 或自动创建。
   *
   * 全程按活动工作面过滤：文档工作台与自由工作台面板互不可见。
   * 隐式解析优先且仅自动命中浏览器面板（browserOnlyWhenImplicit 时不复用 lastTargetWcId 中的 AI 面板），
   * 防止打开外部 URL 时静默覆盖用户的 Web AI 对话；显式 wcId 可操作当前工作面的浏览器或 AI 面板。
   */
  public async resolveTarget(
    explicitWcId: number | undefined,
    allowCreate: boolean,
    initialUrl?: string,
    options?: { browserOnlyWhenImplicit?: boolean }
  ): Promise<TargetResolution> {
    const wrap = (entry: PaneEntry, created: boolean): TargetResolution => ({
      ok: true,
      created,
      target: {
        wcId: entry.wcId,
        paneId: entry.paneId,
        wc: entry.wc,
        kind: entry.kind,
        ...(entry.label ? { label: entry.label } : {}),
        ...(entry.platformId ? { platformId: entry.platformId } : {})
      }
    })
    const surface = this.activeSurface()
    const surfaceEntries = [...this.panes.values()].filter((entry) => entry.surface === surface)

    if (typeof explicitWcId === 'number') {
      const entry = this.panes.get(explicitWcId)
      if (!entry || entry.wc.isDestroyed()) {
        const aliveSurface = surfaceEntries.filter((item) => !item.wc.isDestroyed())
        const hint =
          this.lastTargetWcId !== null && aliveSurface.some((item) => item.wcId === this.lastTargetWcId)
            ? `正确的当前目标可能是 wcId=${this.lastTargetWcId}；`
            : aliveSurface.length === 1
              ? `当前唯一面板的 wcId=${aliveSurface[0].wcId}；`
              : ''
        return {
          ok: false,
          error: `指定的 wcId ${explicitWcId} 不在已注册面板中或已销毁。${hint}最稳妥的做法是省略 wcId 参数（自动解析浏览器面板），或用 browser_tabs 查看可用面板后复制真实 wcId`
        }
      }
      if (entry.surface !== surface) {
        return {
          ok: false,
          error:
            `wcId ${explicitWcId} 属于另一个工作台工作面的面板（当前不在前台），不可操作。` +
            '请省略 wcId 自动解析当前工作面的浏览器面板，或用 browser_tabs 查看可用面板'
        }
      }
      return wrap(entry, false)
    }

    const browserOnly = options?.browserOnlyWhenImplicit === true

    // 步骤 A：上次操作目标
    if (this.lastTargetWcId !== null) {
      const entry = this.panes.get(this.lastTargetWcId)
      if (
        entry &&
        !entry.wc.isDestroyed() &&
        entry.surface === surface &&
        (!browserOnly || entry.kind === 'browser')
      ) {
        return wrap(entry, false)
      }
    }

    // 步骤 B：优先匹配 kind === 'browser' 存活面板
    const alive = surfaceEntries.filter((entry) => !entry.wc.isDestroyed())
    const browserEntries = alive.filter((entry) => entry.kind === 'browser')
    const aiEntries = alive.filter((entry) => entry.kind === 'ai')

    if (browserEntries.length === 1) return wrap(browserEntries[0], false)
    if (browserEntries.length > 1) {
      if (surface === 'workbench') {
        const focused = browserEntries.reduce((best, entry) =>
          entry.attentionAt > best.attentionAt ? entry : best
        )
        return wrap(focused, false)
      }
      const listing = alive
        .map((entry) => {
          const tag = entry.kind === 'ai' ? `网页AI·${entry.label || entry.platformId || entry.paneId}` : '浏览器'
          return `wcId=${entry.wcId} [${tag}] ${entry.url}`
        })
        .join('；')
      return {
        ok: false,
        error: `存在 ${browserEntries.length} 个浏览器面板，请用 wcId 参数明确指定目标（${listing}）；不确定时先调用 browser_tabs`
      }
    }

    // 步骤 C：无浏览器面板但存在网页 AI 面板时，非导航类操作禁止静默新建空白浏览器，给出明确引导
    if (aiEntries.length > 0 && !browserOnly) {
      const listing = aiEntries
        .map((entry) => `wcId=${entry.wcId}（${entry.label || entry.platformId || entry.paneId}，${entry.url}）`)
        .join('；')
      return {
        ok: false,
        error:
          `当前工作面没有已打开的浏览器面板，但检测到以下网页 AI 面板：${listing}。` +
          '如需操作网页 AI 请在工具参数中显式传入对应 wcId（或先调用 browser_tabs 查看）；如需打开普通网页请调用 browser_navigate'
      }
    }

    // 步骤 D：allowCreate 兜底
    if (!allowCreate) {
      return { ok: false, error: '当前没有可用的浏览器或网页 AI 面板' }
    }
    const created = await this.requestCreatePane(initialUrl)
    if (!created) {
      return {
        ok: false,
        error:
          '无法自动创建浏览器面板：当前不在文档工作台/自由组合模式，或主窗口未就绪。' +
          '文档工作台正常情况下编辑区网页标签始终兜底，请重试或检查渲染层是否应答。'
      }
    }
    // 等待渲染层 register-pane 到达（pane-created 先于 register-pane 属正常时序）。
    const deadline = Date.now() + 4000
    while (Date.now() < deadline) {
      const entry = this.panes.get(created.wcId)
      if (entry) return wrap(entry, true)
      await sleep(120)
    }
    return { ok: false, error: '浏览器面板已创建但注册超时，请重试' }
  }

  public noteTargetUsed(wcId: number): void {
    this.lastTargetWcId = wcId
  }

  // ───────────────────────────── 演出广播 ─────────────────────────────

  private sendToMainWindow(channel: string, payload: unknown): void {
    try {
      const mainWc = this.deps.getMainWindowWebContents()
      if (mainWc && !mainWc.isDestroyed()) mainWc.send(channel, payload)
    } catch {
      /* 窗口销毁竞态 */
    }
  }

  /** 动作心跳：500ms 无活动自动结束 overlay（契约：简单计数器或无活动自动结束）。 */
  public noteOverlayActivity(wcId: number): void {
    const now = Date.now()
    const wasActive = (this.overlayUntil.get(wcId) ?? 0) > now
    this.overlayUntil.set(wcId, now + OVERLAY_IDLE_MS)
    if (!wasActive) {
      this.sendToMainWindow('browseruse:overlay-state', { wcId, active: true })
    }
    const existing = this.overlayTimers.get(wcId)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.overlayTimers.delete(wcId)
      if ((this.overlayUntil.get(wcId) ?? 0) <= Date.now()) {
        this.overlayUntil.delete(wcId)
        this.sendToMainWindow('browseruse:overlay-state', { wcId, active: false })
      }
    }, OVERLAY_IDLE_MS + 30)
    this.overlayTimers.set(wcId, timer)
  }

  public isOverlayActive(wcId: number): boolean {
    return (this.overlayUntil.get(wcId) ?? 0) > Date.now()
  }

  /** Agent 即将直连 loadURL：先于 did-navigate 通知渲染层锁存历史抑制。 */
  public noteNavigationIntent(wcId: number): void {
    this.sendToMainWindow('browseruse:navigation-intent', { wcId })
  }

  /**
   * webviewManager 的 before-input-event 键盘拦截查询：
   * Agent 控制期间用户键盘输入直达聚焦的 webview（遮罩只能拦鼠标），
   * 实测会把用户的输入泄漏进表单字段，必须主进程拦截。
   */
  public isKeyboardBlocked(wcId: number): boolean {
    return this.isOverlayActive(wcId)
  }

  /** 接管释放转发：控制期按下的 Escape 不吞掉，转发渲染层触发本地接管（隐藏遮罩）。 */
  public forwardEscapeAsRelease(wcId: number): void {
    this.sendToMainWindow('browseruse:overlay-release', { wcId })
  }

  /**
   * 渲染层用户接管回报（Esc/接管按钮）：立即结束该面板的控制会话窗口，
   * 键盘封锁与遮罩演出同步解除。契约语义是「释放仅停止演出不中止 Agent 任务」，
   * Agent 的下一个动作会经 noteOverlayActivity 开启新的控制会话，演出自然恢复——
   * 与渲染层「下一批 active:true 重新点亮遮罩」的语义对称。
   */
  public handleUserRelease(wcId: number): void {
    const timer = this.overlayTimers.get(wcId)
    if (timer) clearTimeout(timer)
    this.overlayTimers.delete(wcId)
    const wasActive = this.isOverlayActive(wcId)
    this.overlayUntil.delete(wcId)
    if (wasActive) {
      this.sendToMainWindow('browseruse:overlay-state', { wcId, active: false })
    }
  }

  public broadcastCursor(wcId: number, x: number, y: number, vw: number, vh: number, kind: 'move' | 'click' | 'type'): void {
    this.sendToMainWindow('browseruse:cursor-move', {
      wcId,
      x: Math.round(x),
      y: Math.round(y),
      vw,
      vh,
      kind
    })
  }

  // ───────────────────────────── 下载拦截 ─────────────────────────────

  private ensureDownloadHook(wc: WebContents): void {
    if (this.downloadHookInstalled) return
    this.downloadHookInstalled = true
    const session = wc.session
    session.on('will-download', (event, item, source) => {
      try {
        const sourceWcId = source && !source.isDestroyed() ? source.id : undefined
        if (typeof sourceWcId !== 'number') return
        // 生图批量下载上下文优先：不抢占 ImageDownloadService
        if (hasActiveNativeDownloadContext(sourceWcId)) return

        const controlled = this.controlledDownloads.get(sourceWcId)
        if (controlled) {
          const notify = (): void => {
            const list = controlled.waiters.splice(0, controlled.waiters.length)
            for (const wake of list) wake()
          }
          try {
            mkdirSync(controlled.dir, { recursive: true })
          } catch {
            /* 目录创建失败仍由后续 setSavePath 表现 */
          }
          const targetPath = uniquePath(controlled.dir, safeFileName(item.getFilename(), item.getURL()))
          item.setSavePath(targetPath)
          controlled.triggered = true
          controlled.inFlight++
          notify()
          item.once('done', (_e, state) => {
            if (state === 'completed') {
              controlled.completed.push({
                fileName: basename(targetPath),
                savePath: targetPath,
                url: item.getURL() || '',
                totalBytes: item.getTotalBytes(),
                receivedBytes: item.getReceivedBytes()
              })
            } else {
              controlled.errors.push(`下载「${basename(targetPath)}」未完成（状态: ${state}）`)
            }
            controlled.inFlight = Math.max(0, controlled.inFlight - 1)
            notify()
          })
          return
        }

        if (!this.panes.has(sourceWcId)) return
        // 归属窗口按写动作心跳而非演出心跳：点击→页面响应→异步发起下载常超 500ms（D5）。
        if (!this.isDownloadWatchActive(sourceWcId)) return
        event.preventDefault()
        try {
          item.cancel()
        } catch {
          /* preventDefault 已足够 */
        }
        const notices = this.downloadNotices.get(sourceWcId) ?? []
        notices.push({
          fileName: item.getFilename() || 'unknown',
          url: item.getURL() || '',
          totalBytes: item.getTotalBytes()
        })
        this.downloadNotices.set(sourceWcId, notices)
      } catch {
        /* 拦截失败不阻断用户下载 */
      }
    })
  }

  // ───────────────────────────── 关注时间追踪 ─────────────────────────────

  /** 已挂 focus 监听的 webContents id 集：标签反复显示隐藏会重复登记，
   *  listener 按 wcId 去重只挂一次（对齐 ensureDownloadHook 的幂等思路） */
  private attentionHookedWcIds = new Set<number>()

  /**
   * webContents focus 驱动关注时间刷新：用户点击进入网页时 focus 事件到达 main，
   * 多存活目标的目标解析据此判断「用户最近在看哪个浏览器」。
   * 已注销/换绑的 wcId 在回调里重新查表，天然防陈旧写入。
   */
  private ensureAttentionHook(wcId: number, wc: WebContents): void {
    if (this.attentionHookedWcIds.has(wcId)) return
    this.attentionHookedWcIds.add(wcId)
    wc.on('focus', () => {
      const entry = this.panes.get(wcId)
      if (!entry || wc.isDestroyed()) return
      entry.attentionAt = Date.now()
    })
    wc.once('destroyed', () => {
      this.attentionHookedWcIds.delete(wcId)
    })
  }

  /** 写动作心跳：下载归属窗口（点击后异步发起下载的覆盖窗口，宽于演出心跳）。 */
  private downloadWatchUntil = new Map<number, number>()

  private noteWriteAction(wcId: number): void {
    this.downloadWatchUntil.set(wcId, Date.now() + 4000)
  }

  /** 公开给 BrowserDownloadService / workbenchDownloadService：Agent 下载观察窗或受控下载激活时跳过默认下载接管（P1-2） */
  public isDownloadWatchActive(wcId: number): boolean {
    return this.controlledDownloads.has(wcId) || (this.downloadWatchUntil.get(wcId) ?? 0) > Date.now()
  }

  /** 公开给 webviewManager：受控下载激活时允许将 blob:/data: 子窗口转回原 Webview 落盘 */
  public isControlledDownloadActive(wcId: number): boolean {
    return this.controlledDownloads.has(wcId)
  }

  private drainDownloadNotices(wcId: number): Array<{ fileName: string; url: string; totalBytes: number }> {
    const notices = this.downloadNotices.get(wcId) ?? []
    if (notices.length > 0) this.downloadNotices.delete(wcId)
    return notices
  }

  // ───────────────────────────── 感知：快照与代际 ─────────────────────────────

  private async evaluateInPage<T>(wc: WebContents, expression: string): Promise<T | null> {
    try {
      const value: unknown = await withTimeout(wc.executeJavaScript(expression, true), 5000, '页面脚本求值')
      return (value ?? null) as T | null
    } catch {
      return null
    }
  }

  private paneUrl(entry: PaneEntry): string {
    try {
      return entry.wc.getURL() || entry.url
    } catch {
      return entry.url
    }
  }

  private paneTitle(entry: PaneEntry): string {
    try {
      return entry.wc.getTitle() || ''
    } catch {
      return ''
    }
  }

  /** 把快照写入缓存并分配代际；DOM 与 PDF 两条感知路径共用。 */
  private storeSnapshot(
    wcId: number,
    snapshot: DomSnapshot,
    options: { page?: number; forceReindex?: boolean } = {}
  ): DomSnapshot {
    const previous = this.snapshots.get(wcId)
    const hash = hashText(snapshot.llmText)
    const unchanged =
      !options.forceReindex &&
      previous !== undefined &&
      previous.hash === hash &&
      previous.url === snapshot.url &&
      previous.page === snapshot.page
    const snapshotId = unchanged ? previous.snapshotId : (previous?.snapshotId ?? 0) + 1
    snapshot.snapshotId = snapshotId
    this.snapshots.set(wcId, {
      snapshotId,
      url: snapshot.url,
      hash,
      elements: snapshot.elements,
      page: snapshot.page,
      totalPages: snapshot.totalPages,
      pdf: snapshot.pdf
    })
    return snapshot
  }

  private makePdfSnapshot(entry: PaneEntry, info: PdfSnapshotInfo, pdfUrl: string): DomSnapshot {
    const title = info.title || this.paneTitle(entry) || pdfUrl
    const llmText = info.error
      ? `该页面是 PDF，但正文无法读取：${info.error}。不要根据文件名或已有知识编造内容；` +
        '可尝试 browser_screenshot 查看当前页，或检查登录态/链接是否有效。'
      : '该页面是 PDF 文档，DOM 快照不包含正文。请调用 browser_read_pdf 读取文本（默认前 3 页，可用 pages 参数翻页）。'
    return {
      url: pdfUrl,
      title,
      page: 1,
      totalPages: 1,
      viewport: { width: 0, height: 0, scrollY: 0, docHeight: 0 },
      stats: {
        nodesVisited: 0,
        interactiveCount: 0,
        outOfBandInteractiveCount: 0,
        llmTextChars: llmText.length,
        approxTokens: Math.ceil(llmText.length / 4),
        truncated: false,
        paginated: false,
        overThreshold: false,
        elapsedMs: 0
      },
      llmText,
      elements: [],
      pdf: info
    }
  }

  private async resolvePdfUrl(entry: PaneEntry, includeEmbedded: boolean): Promise<PdfUrlResolution | null> {
    const rawUrl = this.paneUrl(entry)
    if (!rawUrl) return null
    const viewerUrl = extractPdfUrlFromViewer(rawUrl)
    if (viewerUrl) return { url: viewerUrl, topLevel: true, strong: true, source: 'viewer' }
    if (isLikelyPdfUrl(rawUrl)) return { url: rawUrl, topLevel: true, strong: false, source: 'url' }
    if (/\.pdf$/i.test(this.paneTitle(entry).trim())) {
      return { url: rawUrl, topLevel: true, strong: false, source: 'title' }
    }
    const probe = await this.evaluateInPage<{
      contentType?: string
      topPdfUrl?: string
      embeddedPdfUrl?: string
    }>(entry.wc, PDF_PAGE_PROBE_SCRIPT)
    if (!probe) return null
    if (probe.topPdfUrl && /^https?:\/\//i.test(probe.topPdfUrl)) {
      return { url: probe.topPdfUrl, topLevel: true, strong: true, source: 'probe' }
    }
    if (
      includeEmbedded &&
      probe.embeddedPdfUrl &&
      /^https?:\/\//i.test(probe.embeddedPdfUrl)
    ) {
      return { url: probe.embeddedPdfUrl, topLevel: false, strong: true, source: 'embed' }
    }
    return null
  }

  /** 取 PDF 缓存；未命中时从同一 Session 下载并在内存中解析。 */
  private async loadPdfCache(
    entry: PaneEntry,
    resolution: PdfUrlResolution
  ): Promise<{ cache: PdfCacheEntry; cached: boolean }> {
    const existing = this.pdfCache.get(entry.wcId)
    if (existing && (existing.url === resolution.url || existing.finalUrl === resolution.url)) {
      return { cache: existing, cached: true }
    }
    const fetched = await withTimeout(
      fetchPdfBytes(entry.wc.session, resolution.url, this.paneUrl(entry)),
      PDF_FETCH_TIMEOUT_MS + 5000,
      'PDF 下载'
    )
    const inspection = await withTimeout(inspectPdf(fetched.bytes), 30_000, 'PDF 解析')
    const cache: PdfCacheEntry = {
      url: resolution.url,
      finalUrl: fetched.finalUrl,
      bytes: fetched.bytes,
      inspection,
      pageTexts: new Map(),
      outlineLoaded: false
    }
    this.pdfCache.set(entry.wcId, cache)
    return { cache, cached: false }
  }

  /**
   * PDF 页面在 takeSnapshot 中只返回短提示，不自动倾倒正文：
   * 正文由 browser_read_pdf 按页读取，避免导航结果 token 膨胀。
   */
  private async inspectPdfForSnapshot(entry: PaneEntry): Promise<DomSnapshot | null> {
    const resolution = await this.resolvePdfUrl(entry, false)
    if (!resolution || !resolution.topLevel) return null
    try {
      const { cache } = await this.loadPdfCache(entry, resolution)
      return this.makePdfSnapshot(
        entry,
        {
          numPages: cache.inspection.numPages,
          title: cache.inspection.title,
          hasTextLayer: cache.inspection.hasTextLayer
        },
        resolution.url
      )
    } catch (error) {
      // 弱 URL 信号但响应不是 PDF（例如 .pdf 链接被重定向到登录 HTML）：回退普通 DOM 快照。
      if (error instanceof PdfNotPdfError && !resolution.strong) return null
      return this.makePdfSnapshot(
        entry,
        {
          numPages: 0,
          title: this.paneTitle(entry),
          hasTextLayer: false,
          error: error instanceof Error ? error.message : String(error)
        },
        resolution.url
      )
    }
  }

  /** 执行序列化并更新缓存。返回值带分配的 snapshotId。 */
  public async takeSnapshot(wcId: number, options: { page?: number; forceReindex?: boolean } = {}): Promise<DomSnapshot | null> {
    const entry = this.panes.get(wcId)
    if (!entry || entry.wc.isDestroyed()) return null
    const pdfSnapshot = await this.inspectPdfForSnapshot(entry)
    if (pdfSnapshot) return this.storeSnapshot(wcId, pdfSnapshot, options)
    const snapshot = await this.evaluateInPage<DomSnapshot>(entry.wc, buildSerializerExpression({ page: options.page }))
    if (!snapshot) return null
    return this.storeSnapshot(wcId, snapshot, options)
  }

  public getSnapshotCache(wcId: number): SnapshotCacheEntry | undefined {
    return this.snapshots.get(wcId)
  }

  /**
   * browser_read_pdf 的服务实现：解析当前目标 PDF，按页返回文本或目录。
   * 不落盘；字节/页文本在内存 LRU 中，导航或面板销毁时清理。
   */
  public async readPdf(wcId: number, options: BrowserPdfReadOptions = {}): Promise<BrowserPdfReadOutcome> {
    const entry = this.panes.get(wcId)
    if (!entry || entry.wc.isDestroyed()) {
      return { success: false, error: '目标浏览器面板不存在或已销毁' }
    }
    const resolution = await this.resolvePdfUrl(entry, true)
    if (!resolution) {
      return {
        success: false,
        error:
          '当前页面不是 PDF。请先用 browser_navigate 打开 PDF，或确认当前面板停留在 PDF 页面；' +
          '内嵌 PDF 的 iframe/object 也会被识别。'
      }
    }
    try {
      const { cache, cached } = await this.loadPdfCache(entry, resolution)
      const mode = options.mode === 'outline' ? 'outline' : 'text'
      if (mode === 'outline') {
        if (!cache.outlineLoaded) {
          const outline = await withTimeout(readPdfOutline(cache.bytes), 30_000, 'PDF 目录解析')
          cache.outline = outline.outline
          cache.outlineLoaded = true
        }
        return {
          success: true,
          data: {
            mode,
            title: cache.inspection.title || this.paneTitle(entry),
            url: resolution.url,
            numPages: cache.inspection.numPages,
            hasTextLayer: cache.inspection.hasTextLayer,
            pages: [],
            chars: 0,
            truncated: false,
            nextPage: null,
            outline: cache.outline ?? [],
            outlineAvailable: (cache.outline ?? []).length > 0,
            cached
          }
        }
      }

      const read = await withTimeout(
        readPdfPages(cache.bytes, {
          pages: options.pages,
          maxChars: options.maxChars,
          cachedPages: cache.pageTexts
        }),
        30_000,
        'PDF 文本读取'
      )
      for (const page of read.pages) {
        if (!page.truncated) cache.pageTexts.set(page.page, page.text)
      }
      return {
        success: true,
        data: {
          mode,
          title: read.title || cache.inspection.title || this.paneTitle(entry),
          url: resolution.url,
          numPages: read.numPages,
          hasTextLayer: cache.inspection.hasTextLayer,
          pages: read.pages,
          chars: read.chars,
          truncated: read.truncated,
          nextPage: read.nextPage,
          outline: [],
          outlineAvailable: read.outlineAvailable,
          cached
        }
      }
    } catch (error) {
      return {
        success: false,
        error: `PDF 读取失败：${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  /**
   * 动作前的代际与元素校验。
   * 返回元素元数据，或中文错误文案。
   */
  public resolveElementForAction(
    wcId: number,
    index: number,
    snapshotId: number | undefined
  ): { ok: true; element: SerializedElement; cache: SnapshotCacheEntry } | { ok: false; error: string } {
    const cache = this.snapshots.get(wcId)
    if (!cache) {
      return { ok: false, error: '该面板还没有快照，请先调用 browser_snapshot 获取页面结构和元素序号' }
    }
    if (typeof snapshotId === 'number' && snapshotId !== cache.snapshotId) {
      return {
        ok: false,
        error: `快照已过期（你持有的是第 ${snapshotId} 代，当前是第 ${cache.snapshotId} 代）。页面在你上次快照后已变化，请重新调用 browser_snapshot`
      }
    }
    const element = cache.elements[index]
    if (!element) {
      return {
        ok: false,
        error: `序号 ${index} 不存在于当前快照（共 ${cache.elements.length} 个可交互元素），请检查 browser_snapshot 输出`
      }
    }
    return { ok: true, element, cache }
  }

  // ───────────────────────────── CDP 通道 ─────────────────────────────

  /**
   * debugger 生命周期：常驻 attach + 归属簿记。
   * - 我们自己 attach 的（attachedByUs），在 unregister/destroy 时 detach 释放——
   *   常驻 attach 改变 webview 行为（debugger 附着期间 beforeunload 拦截语义变化），不能无限持有；
   * - 复用其他内部消费者（AutomationService 拖拽等）的 attach 时，绝不替对方 detach，
   *   反向亦然：我们不主动 detach 非自有 attach，对方用后即拆导致的通道中断由下次动作时
   *   ensure 重挂恢复（行为抖动可自愈）。
   * 不复用 dispatchFileDrop 的"每次操作 attach/detach"模式：browser-use 动作是高频密集的
   * 连续调用，实测反复 attach/detach 竞态会随机卡死后续 CDP 命令；
   * CDP 会话本身支持并发 sendCommand 多路复用。
   */
  private attachedByUs = new Set<number>()
  private attachedBorrowed = new Set<number>()

  private ensureDebuggerAttached(wc: WebContents): void {
    if (wc.isDestroyed()) return
    if (wc.debugger.isAttached()) {
      // 既有 attach：区分自有与借用；自有无需动作，借用只记账不夺权
      if (!this.attachedByUs.has(wc.id)) this.attachedBorrowed.add(wc.id)
      return
    }
    // 未附着但簿记声称自持：通道被其他消费者（用后即拆模式）连带拆掉，簿记作废重挂
    this.attachedByUs.delete(wc.id)
    this.attachedBorrowed.delete(wc.id)
    try {
      wc.debugger.attach('1.3')
      this.attachedByUs.add(wc.id)
    } catch {
      /* attach 失败由后续 sendCommand 报错体现 */
    }
  }

  /** 只拆除我们自己挂上的 debugger；借用的通道所有权归原消费者，不动。 */
  private releaseDebugger(wcId: number): void {
    this.attachedBorrowed.delete(wcId)
    if (!this.attachedByUs.delete(wcId)) return
    const entry = this.panes.get(wcId)
    const wc = entry?.wc
    if (!wc || wc.isDestroyed()) return
    try {
      if (wc.debugger.isAttached()) wc.debugger.detach()
    } catch {
      /* guest 销毁竞态下 detach 抛错无害 */
    }
  }

  /** 进入 Google 等强风控认证页前剥离全部调试器附着，避免暴露 CDP 痕迹。 */
  public detachDebuggerIfAttached(wcId: number): void {
    this.releaseDebugger(wcId)
    const wc = electronWebContents.fromId(wcId)
    if (!wc || wc.isDestroyed()) return
    try {
      if (wc.debugger.isAttached()) wc.debugger.detach()
    } catch {
      /* guest 销毁竞态下 detach 抛错无害 */
    }
  }

  private async withDebugger<T>(wc: WebContents, fn: (send: (method: string, params?: object) => Promise<unknown>) => Promise<T>): Promise<T> {
    this.ensureDebuggerAttached(wc)
    const send = (method: string, params?: object): Promise<unknown> =>
      withTimeout(wc.debugger.sendCommand(method, params ?? {}) as Promise<unknown>, 5000, `CDP ${method}`)
    return await fn(send)
  }

  // ───────────────────────────── 动作层 ─────────────────────────────

  /**
   * 动作后重快照并对比哈希（domChanged 判定与索引刷新）。
   * 变化时代际递增、缓存刷新；不变化保持原代际（链式动作可复用 snapshotId）。
   */
  private async resnapshotAfterAction(wcId: number): Promise<{ domChanged: boolean; snapshot: DomSnapshot | null }> {
    const before = this.snapshots.get(wcId)
    const snapshot = await this.takeSnapshot(wcId)
    if (!snapshot) return { domChanged: false, snapshot: null }
    const domChanged = !before || before.hash !== hashText(snapshot.llmText) || before.url !== snapshot.url
    return { domChanged, snapshot }
  }

  private waitControlledSignal(ctx: ControlledDownloadCtx, maxMs: number): Promise<void> {
    if (maxMs <= 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let settled = false
      const done = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const idx = ctx.waiters.indexOf(done)
        if (idx >= 0) ctx.waiters.splice(idx, 1)
        resolve()
      }
      const timer = setTimeout(done, maxMs)
      ctx.waiters.push(done)
    })
  }

  public async clickElement(
    target: BrowserActionTarget,
    element: SerializedElement,
    options?: {
      expectDownload?: boolean
      downloadDir?: string
      downloadTimeoutMs?: number
    }
  ): Promise<{
    success: boolean
    error?: string
    method?: 'cdp' | 'element-click'
    domChanged?: boolean
    navigated?: boolean
    newUrl?: string
    snapshotId?: number
    interactiveCount?: number
    downloads?: Array<{ fileName: string; url: string; totalBytes: number }>
    savedDownloads?: BrowserDownloadSavedItem[]
    downloadErrors?: string[]
  }> {
    const { wc, wcId } = target
    this.noteOverlayActivity(wcId)
    this.noteWriteAction(wcId)

    let controlledCtx: ControlledDownloadCtx | null = null
    if (options?.expectDownload && options.downloadDir) {
      try {
        mkdirSync(options.downloadDir, { recursive: true })
      } catch (error) {
        return {
          success: false,
          error: `创建下载目录失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }
      this.ensureDownloadHook(wc)
      controlledCtx = {
        dir: options.downloadDir,
        completed: [],
        errors: [],
        inFlight: 0,
        triggered: false,
        waiters: []
      }
      this.controlledDownloads.set(wcId, controlledCtx)
    }

    try {
      const located = await this.evaluateInPage<LocateResult>(wc, buildLocateExpression(element))
      if (!located || !located.found) {
        return {
          success: false,
          error: '元素已从页面中消失（DOM 漂移），请重新调用 browser_snapshot 获取最新序号'
        }
      }
      const cx = located.cx ?? 0
      const cy = located.cy ?? 0
      const vw = located.vw ?? 0
      const vh = located.vh ?? 0
      const urlBefore = (() => {
        try {
          return wc.getURL()
        } catch {
          return ''
        }
      })()
      const hashBefore = this.snapshots.get(wcId)?.hash

      this.broadcastCursor(wcId, cx, cy, vw, vh, 'move')
      await sleep(120)

      let method: 'cdp' | 'element-click' = 'cdp'
      try {
        await this.withDebugger(wc, async (send) => {
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy })
          await send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: cx,
            y: cy,
            button: 'left',
            clickCount: 1
          })
          await sleep(40)
          await send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: cx,
            y: cy,
            button: 'left',
            clickCount: 1
          })
        })
      } catch (error) {
        return { success: false, error: `CDP 点击注入失败: ${error instanceof Error ? error.message : String(error)}` }
      }
      this.broadcastCursor(wcId, cx, cy, vw, vh, 'click')
      this.noteOverlayActivity(wcId)

      // 等待页面响应后对比序列化哈希；无响应降级 el.click()
      await sleep(350)
      const urlAfterCdp = (() => {
        try {
          return wc.getURL()
        } catch {
          return ''
        }
      })()
      let probe = await this.takeSnapshot(wcId)
      // llmText 不含状态指纹（checked/value/aria-expanded/className），
      // 勾选类元素「状态变了文本没变」会被误判无响应从而二次点击反转状态（D4）——补状态指纹对比。
      // 同时若点击已经触发了下载，必须计入已响应，避免降级 el.click() 重复触发双份下载。
      const fingerprintAfter = await this.evaluateInPage<{ fp?: string }>(wc, buildStateFingerprintExpression(element))
      const downloadTriggeredByCdp =
        Boolean(controlledCtx?.triggered) || (this.downloadNotices.get(wcId)?.length ?? 0) > 0
      const cdpResponded =
        urlAfterCdp !== urlBefore ||
        (probe !== null && hashText(probe.llmText) !== hashBefore) ||
        Boolean(fingerprintAfter?.fp && located.stateFp && fingerprintAfter.fp !== located.stateFp) ||
        downloadTriggeredByCdp

      if (!cdpResponded) {
        // 坐标注入无 DOM 响应（动画位移/遮挡等 miss）→ 降级 el.click()
        const fallback = await this.evaluateInPage<{ done: boolean; error?: string }>(wc, buildElementClickExpression(element))
        if (!fallback?.done) {
          return {
            success: false,
            method,
            error: `点击未产生任何页面响应，且 el.click() 兜底失败${fallback?.error ? `: ${fallback.error}` : '（元素不可点击或已失效）'}。请重新快照确认元素状态`,
            downloads: this.drainDownloadNotices(wcId)
          }
        }
        method = 'element-click'
        await sleep(350)
        probe = await this.takeSnapshot(wcId)
      }

      if (controlledCtx) {
        const triggerDeadline = Date.now() + 4500
        while (!controlledCtx.triggered && Date.now() < triggerDeadline) {
          await this.waitControlledSignal(controlledCtx, triggerDeadline - Date.now())
        }
        if (controlledCtx.triggered) {
          const dlDeadline = Date.now() + (options?.downloadTimeoutMs ?? 30_000)
          while (controlledCtx.inFlight > 0 && Date.now() < dlDeadline) {
            await this.waitControlledSignal(controlledCtx, dlDeadline - Date.now())
          }
          // 留 250ms 承接连续多文件触发
          await sleep(250)
          while (controlledCtx.inFlight > 0 && Date.now() < dlDeadline) {
            await this.waitControlledSignal(controlledCtx, dlDeadline - Date.now())
          }
          if (controlledCtx.inFlight > 0) {
            controlledCtx.errors.push('部分文件下载在等待上限内尚未完成')
          }
        }
      }

      const finalUrl = (() => {
        try {
          return wc.getURL()
        } catch {
          return ''
        }
      })()
      const navigated = finalUrl !== urlBefore
      const cache = this.snapshots.get(wcId)
      // 下载窗口续期：窗口从动作开始起算会被动作自身耗时（聚焦+快照+指纹求值 1-2.5s）侵蚀，
      // 收尾时续期保证动作结束后异步发起的下载仍在归属窗内（N5）
      this.noteWriteAction(wcId)
      return {
        success: true,
        method,
        domChanged: probe ? navigated || hashText(probe.llmText) !== hashBefore : undefined,
        navigated,
        ...(navigated ? { newUrl: finalUrl } : {}),
        snapshotId: cache?.snapshotId,
        interactiveCount: cache?.elements.length,
        downloads: this.drainDownloadNotices(wcId),
        ...(controlledCtx
          ? {
              savedDownloads: [...controlledCtx.completed],
              downloadErrors: [...controlledCtx.errors]
            }
          : {})
      }
    } finally {
      if (controlledCtx) {
        this.controlledDownloads.delete(wcId)
      }
    }
  }

  public async typeIntoElement(
    target: BrowserActionTarget,
    element: SerializedElement,
    text: string,
    clear: boolean,
    submit = false
  ): Promise<{
    success: boolean
    error?: string
    method?: 'insertText' | 'execCommand' | 'value-injection'
    readbackMatched?: boolean
    submitted?: boolean
    domChanged?: boolean
    snapshotId?: number
    downloads?: Array<{ fileName: string; url: string; totalBytes: number }>
  }> {
    const { wc, wcId } = target
    this.noteOverlayActivity(wcId)
    this.noteWriteAction(wcId)

    const located = await this.evaluateInPage<LocateResult>(wc, buildLocateExpression(element))
    if (!located || !located.found) {
      return { success: false, error: '输入目标元素已从页面中消失，请重新调用 browser_snapshot' }
    }
    // 追加模式下降级重试前的恢复基准：层间失败会把元素值恢复到输入前的原始值，
    // 避免 insertText 部分写入与后续层级叠加产生重复文本；
    // 同时绝不破坏用户输入前已有的内容（不用清空做清理）。
    const originalReadback = await this.evaluateInPage<{ found: boolean; value: string }>(wc, buildReadbackExpression(element))
    const originalValue = originalReadback?.found ? originalReadback.value : ''
    const cx = located.cx ?? 0
    const cy = located.cy ?? 0
    const vw = located.vw ?? 0
    const vh = located.vh ?? 0

    // 点击聚焦（坐标注入，与 click 同路径但不做响应降级——聚焦本身不改变 DOM）
    this.broadcastCursor(wcId, cx, cy, vw, vh, 'move')
    await sleep(100)
    try {
      await this.withDebugger(wc, async (send) => {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy })
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 })
        await sleep(30)
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 })
      })
    } catch {
      /* 聚焦失败不立即放弃，页面内 focus() 仍可能生效 */
    }
    await sleep(120)
    this.broadcastCursor(wcId, cx, cy, vw, vh, 'type')
    this.noteOverlayActivity(wcId)

    const expectedNorm = normalizeForCompare(text)
    const readbackMatches = async (): Promise<boolean> => {
      const readback = await this.evaluateInPage<{ found: boolean; value: string }>(wc, buildReadbackExpression(element))
      if (!readback || !readback.found) return false
      const got = normalizeForCompare(readback.value)
      if (!got && !expectedNorm) return true
      if (clear) return got === expectedNorm
      return got.includes(expectedNorm)
    }

    let method: 'insertText' | 'execCommand' | 'value-injection' | undefined

    // 层一：CDP Input.insertText（isTrusted 级输入，原生 input/textarea 已验证）
    try {
      await this.withDebugger(wc, async (send) => {
        if (clear) {
          const modifiers = process.platform === 'darwin' ? 4 : 2 // meta / ctrl
          await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers })
          await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers })
          await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete' })
          await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete' })
        }
        await send('Input.insertText', { text })
      })
      await sleep(100)
      if (await readbackMatches()) {
        method = 'insertText'
      }
    } catch {
      /* 降级到层二 */
    }

    // 层二：execCommand insertText（contenteditable/ProseMirror 框架感知）。
    // 层一部分写入但读回不匹配时先恢复到输入前原值再降级（保留用户已有内容）。
    if (!method) {
      if (!clear) {
        await this.evaluateInPage<{ done: boolean }>(wc, buildValueInjectionTypeExpression(element, originalValue, true))
      }
      await this.evaluateInPage<{ done: boolean }>(wc, buildExecCommandTypeExpression(element, text, clear))
      await sleep(100)
      if (await readbackMatches()) {
        method = 'execCommand'
      }
    }

    // 层三：值注入 + InputEvent 受控组件握手链
    if (!method) {
      if (!clear) {
        await this.evaluateInPage<{ done: boolean }>(wc, buildValueInjectionTypeExpression(element, originalValue, true))
      }
      const injected = await this.evaluateInPage<{ done: boolean }>(wc, buildValueInjectionTypeExpression(element, text, clear))
      await sleep(100)
      if (injected?.done && (await readbackMatches())) {
        method = 'value-injection'
      }
    }

    this.noteOverlayActivity(wcId)
    const cache = this.snapshots.get(wcId)
    if (!method) {
      return {
        success: false,
        error: '三层输入策略（insertText / execCommand / 值注入）读回验证均失败，文本未能进入目标元素',
        downloads: this.drainDownloadNotices(wcId)
      }
    }
    if (!submit) {
      // 输入后刷新索引（值变化通常不改变 llmText 结构，代际按哈希自然处理）
      await this.takeSnapshot(wcId)
      const refreshed = this.snapshots.get(wcId)
      this.noteWriteAction(wcId)
      return {
        success: true,
        method,
        readbackMatched: true,
        snapshotId: refreshed?.snapshotId ?? cache?.snapshotId,
        downloads: this.drainDownloadNotices(wcId)
      }
    }

    const hashBefore = cache?.hash
    try {
      await this.withDebugger(wc, async (send) => {
        await send('Input.dispatchKeyEvent', {
          type: 'keyDown',
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          text: '\r'
        })
        await sleep(30)
        await send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          key: 'Enter',
          code: 'Enter',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13
        })
      })
    } catch (error) {
      return {
        success: false,
        error: `文本已输入，但按 Enter 提交失败: ${error instanceof Error ? error.message : String(error)}`,
        downloads: this.drainDownloadNotices(wcId)
      }
    }
    this.noteOverlayActivity(wcId)
    await sleep(350)
    const refreshed = await this.takeSnapshot(wcId)
    const domChanged = refreshed ? hashText(refreshed.llmText) !== hashBefore : undefined
    this.noteWriteAction(wcId)
    return {
      success: true,
      method,
      readbackMatched: true,
      submitted: true,
      domChanged,
      snapshotId: refreshed?.snapshotId ?? cache?.snapshotId,
      downloads: this.drainDownloadNotices(wcId)
    }
  }

  public async scrollPage(
    target: BrowserActionTarget,
    direction: 'up' | 'down' | 'left' | 'right',
    amount: number
  ): Promise<{ success: boolean; error?: string; snapshotId?: number; page?: number; totalPages?: number }> {
    const { wc, wcId } = target
    this.noteOverlayActivity(wcId)
    const viewport = await this.evaluateInPage<{ vw: number; vh: number }>(
      wc,
      '({vw: window.innerWidth, vh: window.innerHeight})'
    )
    const vw = viewport?.vw ?? 800
    const vh = viewport?.vh ?? 600
    const cx = vw / 2
    const cy = vh / 2
    const delta = Math.max(60, Math.min(amount, 2000))
    const deltaX = direction === 'left' ? -delta : direction === 'right' ? delta : 0
    const deltaY = direction === 'up' ? -delta : direction === 'down' ? delta : 0

    try {
      await this.withDebugger(wc, async (send) => {
        await send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: cx,
          y: cy,
          deltaX,
          deltaY
        })
      })
    } catch {
      // CDP 失败时 JS 兜底
      await this.evaluateInPage(
        wc,
        `window.scrollBy(${deltaX}, ${deltaY}); true`
      )
    }
    this.broadcastCursor(wcId, cx, cy, vw, vh, 'move')
    this.noteOverlayActivity(wcId)
    await sleep(250)

    // 滚动后强制重索引（契约：索引失效重编）
    const snapshot = await this.takeSnapshot(wcId, { forceReindex: true })
    if (!snapshot) {
      return { success: false, error: '滚动后快照失败，页面可能已销毁' }
    }
    return {
      success: true,
      snapshotId: snapshot.snapshotId,
      page: snapshot.page,
      totalPages: snapshot.totalPages
    }
  }

  public async navigateTo(
    target: BrowserActionTarget,
    url: string
  ): Promise<{ success: boolean; error?: string; finalUrl?: string; title?: string }> {
    const { wc, wcId } = target
    if (target.kind === 'ai') {
      const liveUrl = (() => {
        try {
          return wc.getURL()
        } catch {
          return ''
        }
      })()
      const fallbackUrl = this.panes.get(wcId)?.url || ''
      const currentDomain = domainKeyOfUrl(liveUrl) || domainKeyOfUrl(fallbackUrl)
      const targetDomain = domainKeyOfUrl(url)
      if (targetDomain && currentDomain && targetDomain !== currentDomain) {
        const aiName = target.label || target.platformId || target.paneId
        return {
          success: false,
          error:
            `目标 wcId=${wcId} 是网页 AI 面板（${aiName}），不允许导航到外部域名 ${targetDomain}（当前属于 ${currentDomain}）。` +
            '如需打开普通网页，请省略 wcId 参数以使用浏览器面板。'
        }
      }
    }
    this.noteOverlayActivity(wcId)
    // 创建面板路径下渲染层已按目标 url 发起过导航（D1 修复），重复 loadURL 造成双重加载。
    // 页面已在目标 url 或正在加载它时直接复用现状，仅等待安定。
    try {
      const current = wc.getURL()
      if (current === url) {
        // 同 url 但仍在加载中：等安定后再报成功，避免快照落在半渲染页面上
        if (wc.isLoading()) {
          return await this.waitNavigationSettled(target, url)
        }
        await sleep(400)
        const entry = this.panes.get(wcId)
        if (entry) entry.url = current
        return { success: true, finalUrl: current, title: wc.getTitle() || '' }
      }
    } catch {
      /* destroyed race，走正常导航报错路径 */
    }
    // 实际导航前清理旧 PDF 缓存，避免同一面板换页后仍读到上一篇文档。
    this.pdfCache.delete(wcId)
    // loadURL 自身等待 did-finish-load/did-fail-load 落定并以 reject 上报错误（含错误码），
    // 无需再叠事件监听；但必须与超时竞速——挂死的页面 loadURL 永不落定，裸 await 会让超时失效
    let timeoutId: NodeJS.Timeout | null = null
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => reject(new Error('导航超时（15 秒未完成加载）')), NAVIGATE_TIMEOUT_MS)
    })
    try {
      this.noteNavigationIntent(wcId)
      await Promise.race([wc.loadURL(url), timeoutPromise])
    } catch (error) {
      return { success: false, error: `导航失败: ${error instanceof Error ? error.message : String(error)}` }
    } finally {
      if (timeoutId) clearTimeout(timeoutId)
    }
    // SPA 渲染缓冲
    await sleep(400)
    const entry = this.panes.get(wcId)
    let finalUrl = url
    let title = ''
    try {
      finalUrl = wc.getURL() || url
      title = wc.getTitle() || ''
      if (entry) entry.url = finalUrl
    } catch {
      /* destroyed race */
    }
    return { success: true, finalUrl, title }
  }

  /**
   * 等待既有导航安定（不发起新 loadURL）：创建面板路径的渲染层导航已在途中，
   * 二次 loadURL 会触发 ERR_ABORTED 竞态。等待加载完成/超时后读最终状态。
   */
  public async waitNavigationSettled(
    target: BrowserActionTarget,
    expectedUrl: string
  ): Promise<{ success: boolean; error?: string; finalUrl?: string; title?: string }> {
    const { wc, wcId } = target
    this.noteOverlayActivity(wcId)
    const deadline = Date.now() + NAVIGATE_TIMEOUT_MS
    // 主框架导航失败的可靠信号是 did-fail-load，而非 URL 嗅探：
    // 实测 Chromium 失败页 getURL() 既可能停在 chrome-error://，也可能仍返回目标 URL
    // （取决于 commit 时序），URL 判定不可靠。ERR_ABORTED(-3) 是导航被新导航打断，不算失败。
    let mainFrameFailReason: string | null = null
    const onFailLoad = (_event: unknown, errorCode: number, errorDescription: string, _validatedURL: string, isMainFrame: boolean): void => {
      if (isMainFrame && errorCode !== -3) mainFrameFailReason = `${errorDescription} (${errorCode})`
    }
    wc.on('did-fail-load', onFailLoad)
    let finalUrl = ''
    try {
      while (Date.now() < deadline) {
        try {
          if (wc.isDestroyed()) return { success: false, error: '页面在加载过程中被销毁' }
          finalUrl = wc.getURL()
          // about:blank 不能视为落定：webview 恒以 about:blank 挂载并在附着完成时就触发
          // dom-ready 注册，真实导航由渲染层 effect 异步发起。若此时误认为落定，会提前退出
          // 并把「导航尚未开始」误报为导航失败（N1 竞态）
          if (finalUrl && finalUrl !== 'about:blank' && !wc.isLoading()) break
        } catch {
          return { success: false, error: '页面在加载过程中被销毁' }
        }
        await sleep(250)
      }
    } finally {
      wc.removeListener('did-fail-load', onFailLoad)
    }
    if (!finalUrl || finalUrl === 'about:blank') {
      return { success: false, error: `导航超时或失败：页面未能加载 ${expectedUrl}` }
    }
    // chrome-error:// 是 Chromium 错误页（DNS 失败/拒绝连接等），不能当作导航成功——
    // 实测无此判定时负例域名会被误报「已打开 chrome-error 页」。
    // 双判：getURL 嗅探覆盖失败发生在监听窗口之前的残留态，事件监听覆盖等待期间发生的失败。
    if (finalUrl.startsWith('chrome-error://')) {
      return { success: false, error: `导航失败：无法加载 ${expectedUrl}（网络错误或域名不可达）` }
    }
    if (mainFrameFailReason) {
      return { success: false, error: `导航失败：${mainFrameFailReason}`, finalUrl }
    }
    await sleep(400)
    const entry = this.panes.get(wcId)
    if (entry) {
      const cached = this.pdfCache.get(wcId)
      if (cached && cached.url !== finalUrl && cached.finalUrl !== finalUrl) this.pdfCache.delete(wcId)
      entry.url = finalUrl
    }
    let title = ''
    try {
      title = wc.getTitle() || ''
    } catch {
      /* destroyed race */
    }
    return { success: true, finalUrl, title }
  }

  /**
   * 纯只读等待：支持固定时长（time）、文本出现（text）、文本消失（textGone）、
   * 页面可见文本稳定（untilStable）。
   * 等待期间绝不调用 noteOverlayActivity，不弹出遮罩也不封锁用户键鼠；支持 AbortSignal 立即取消。
   */
  public async waitFor(
    target: BrowserActionTarget,
    options: BrowserWaitForOptions
  ): Promise<BrowserWaitForOutcome> {
    const { wc } = target
    const startTime = Date.now()
    const elapsed = (): number => Date.now() - startTime
    const signal = options.signal

    if (signal?.aborted) {
      return { success: false, matched: false, reason: 'aborted', elapsedMs: elapsed(), error: '等待已取消' }
    }
    if (wc.isDestroyed()) {
      return { success: false, matched: false, reason: 'error', elapsedMs: elapsed(), error: '目标面板页面已销毁' }
    }

    const text = options.text?.trim() || undefined
    const textGone = options.textGone?.trim() || undefined
    const untilStable = options.untilStable === true
    const hasTime = typeof options.timeSeconds === 'number' && Number.isFinite(options.timeSeconds)
    const clampedTimeMs = hasTime
      ? Math.round(Math.min(30, Math.max(0.5, options.timeSeconds!)) * 1000)
      : undefined

    if (!hasTime && !text && !textGone && !untilStable) {
      return {
        success: false,
        matched: false,
        reason: 'error',
        elapsedMs: elapsed(),
        error: '至少提供 time、text、textGone 或 untilStable 之一'
      }
    }

    // 纯定时模式：分片睡眠以响应销毁与 AbortSignal
    if (!text && !textGone && !untilStable) {
      const targetMs = clampedTimeMs!
      while (!signal?.aborted && !wc.isDestroyed()) {
        const remaining = targetMs - elapsed()
        if (remaining <= 0) {
          return { success: true, matched: true, reason: 'time', elapsedMs: elapsed() }
        }
        const completed = await sleepAbortable(Math.min(450, remaining), signal)
        if (!completed) break
      }
      if (signal?.aborted) {
        return { success: false, matched: false, reason: 'aborted', elapsedMs: elapsed(), error: '等待已取消' }
      }
      return { success: false, matched: false, reason: 'error', elapsedMs: elapsed(), error: '目标面板页面已销毁' }
    }

    // 条件模式：页面内轻量探针计算子串与 FNV-1a 32 位哈希（不回传整页正文）
    const timeoutMs = clampedTimeMs ?? 15_000
    const stableMs = Math.round(Math.min(5000, Math.max(500, options.stableMs ?? 2000)))
    const textLowerJson = JSON.stringify(text ? text.toLowerCase() : '')
    const textGoneLowerJson = JSON.stringify(textGone ? textGone.toLowerCase() : '')
    const probeExpr =
      '(function(){' +
      'var raw=(document.body&&(document.body.innerText||document.body.textContent))||"";' +
      `var tl=${textLowerJson};var tgl=${textGoneLowerJson};` +
      'var lower=(tl||tgl)?raw.toLowerCase():"";' +
      'var hasText=tl?lower.indexOf(tl)!==-1:false;' +
      'var hasTextGone=tgl?lower.indexOf(tgl)!==-1:false;' +
      'var h=2166136261;' +
      'for(var i=0;i<raw.length;i++){h^=raw.charCodeAt(i);h=Math.imul(h,16777619);}' +
      'var hash=(h>>>0).toString(36)+":"+raw.length;' +
      'return{hasText:hasText,hasTextGone:hasTextGone,hash:hash,len:raw.length};' +
      '})()'

    let lastHash: string | null = null
    let lastChangeAt = startTime
    let sawChange = false
    const unchangedGraceMs = Math.max(stableMs, Math.min(timeoutMs, 5000))

    while (!signal?.aborted && !wc.isDestroyed()) {
      const probe = await this.evaluateInPage<{
        hasText: boolean
        hasTextGone: boolean
        hash: string
        len: number
      }>(wc, probeExpr)

      if (signal?.aborted || wc.isDestroyed()) break

      const now = Date.now()
      if (probe) {
        if (text && probe.hasText === true) {
          return { success: true, matched: true, reason: 'text', elapsedMs: now - startTime }
        }
        if (textGone && probe.hasTextGone === false) {
          return { success: true, matched: true, reason: 'textGone', elapsedMs: now - startTime }
        }
        if (untilStable) {
          if (lastHash === null) {
            lastHash = probe.hash
            lastChangeAt = now
          } else if (probe.hash !== lastHash) {
            lastHash = probe.hash
            lastChangeAt = now
            sawChange = true
          }
          if (sawChange && now - lastChangeAt >= stableMs) {
            return { success: true, matched: true, reason: 'stable', elapsedMs: now - startTime, changed: true }
          }
          if (!sawChange && now - startTime >= unchangedGraceMs) {
            return {
              success: true,
              matched: true,
              reason: 'stable-unchanged',
              elapsedMs: now - startTime,
              changed: false
            }
          }
        }
      }

      const remaining = timeoutMs - (Date.now() - startTime)
      if (remaining <= 0) {
        return { success: true, matched: false, reason: 'timeout', elapsedMs: Date.now() - startTime }
      }
      const completed = await sleepAbortable(Math.min(450, remaining), signal)
      if (!completed) break
    }

    if (signal?.aborted) {
      return { success: false, matched: false, reason: 'aborted', elapsedMs: elapsed(), error: '等待已取消' }
    }
    return { success: false, matched: false, reason: 'error', elapsedMs: elapsed(), error: '目标面板页面已销毁' }
  }

  /** 截图：CDP Page.captureScreenshot，返回 JPEG Buffer。 */
  public async captureScreenshot(target: BrowserActionTarget): Promise<{ success: boolean; jpeg?: Buffer; error?: string }> {
    const { wc, wcId } = target
    this.noteOverlayActivity(wcId)
    try {
      const result = await this.withDebugger(wc, async (send) => {
        const shot = (await send('Page.captureScreenshot', { format: 'jpeg', quality: 82 })) as { data?: string } | undefined
        return shot?.data ? Buffer.from(shot.data, 'base64') : null
      })
      if (!result) return { success: false, error: '截图返回为空' }
      return { success: true, jpeg: result }
    } catch (error) {
      return { success: false, error: `截图失败: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  // ───────────────────────────── 权限集成 ─────────────────────────────

  /** 元素语义摘要，供审批叙事使用（站点 + 元素语义）。 */
  public describeElementForNarration(wcId: number, index: number): string | undefined {
    const element = this.snapshots.get(wcId)?.elements[index]
    if (!element) return undefined
    const parts: string[] = []
    if (element.text) parts.push(`「${element.text.slice(0, 40)}」`)
    if (element.ariaLabel) parts.push(`「${element.ariaLabel.slice(0, 40)}」`)
    if (element.href) parts.push(element.href.slice(0, 60))
    if (parts.length === 0) parts.push(`<${element.tag}> 第 ${index} 号元素`)
    return parts.join(' ')
  }

  /** 决定性动作词表的检测输入：元素可见文本 + aria-label 拼接。 */
  private detectionTextForElement(wcId: number, index: number): string | undefined {
    const element = this.snapshots.get(wcId)?.elements[index]
    if (!element) return undefined
    const parts = [element.text, element.ariaLabel].filter((s): s is string => typeof s === 'string' && s.length > 0)
    return parts.length ? parts.join(' ') : undefined
  }

  private resolveEntryForToolArgs(toolName: string, args: Record<string, unknown>): PaneEntry | undefined {
    const surface = this.activeSurface()
    const browserOnly = toolName === 'browser_navigate'
    if (typeof args.wcId === 'number') {
      const entry = this.panes.get(args.wcId)
      return entry && entry.surface === surface ? entry : undefined
    }
    if (this.lastTargetWcId !== null) {
      const entry = this.panes.get(this.lastTargetWcId)
      if (entry && entry.surface === surface && (!browserOnly || entry.kind === 'browser')) {
        return entry
      }
    }
    const browserEntries = [...this.panes.values()].filter(
      (entry) => entry.surface === surface && entry.kind === 'browser' && !entry.wc.isDestroyed()
    )
    if (browserEntries.length === 1) return browserEntries[0]
    if (browserEntries.length > 1 && surface === 'workbench') {
      return browserEntries.reduce((best, entry) =>
        entry.attentionAt > best.attentionAt ? entry : best
      )
    }
    return undefined
  }

  private resolveUrlForToolArgs(toolName: string, args: Record<string, unknown>): string {
    if (typeof args.url === 'string' && args.url) return args.url
    return this.resolveEntryForToolArgs(toolName, args)?.url ?? ''
  }

  /**
   * PermissionEngine 集成 hook：按工具调用参数推导目标域名授权判定。
   * navigate 用目标 URL；click/type/scroll 用面板当前 URL。
   */
  private buildPermissionVerdict(
    toolName: string,
    args: Record<string, unknown>
  ): {
    domain: string
    sensitiveCategory: string | null
    consequential: { category: string; matched: string; label: string } | null
    verdict: 'allow' | 'ask' | 'deny'
    reason?: string
    elementLabel?: string
  } | null {
    const url = this.resolveUrlForToolArgs(toolName, args)
    if (!url || !/^https?:\/\//i.test(url)) return null
    const decision = this.grants.decide(url)
    const targetEntry = this.resolveEntryForToolArgs(toolName, args)
    const targetWcId = targetEntry?.wcId
    const baseLabel =
      typeof args.index === 'number' && typeof targetWcId === 'number'
        ? this.describeElementForNarration(targetWcId, args.index)
        : undefined
    const elementLabel =
      toolName === 'browser_click' && args.expectDownload === true
        ? `${baseLabel ? baseLabel + ' ' : ''}（允许下载文件到工作区）`
        : baseLabel
    // 决定性动作词表：仅 click/type 有动作目标元素。命中后该动作豁免域名记忆与
    // bypass 直通（逐次确认），语义优先级高于域名维度；Web AI 面板豁免 send message。
    const consequential =
      (toolName === 'browser_click' || toolName === 'browser_type') &&
      typeof args.index === 'number' &&
      typeof targetWcId === 'number'
        ? detectConsequentialAction(
            this.detectionTextForElement(targetWcId, args.index),
            { isAiPane: targetEntry?.kind === 'ai' }
          )
        : null
    const isWriteLike = toolName === 'browser_click' || toolName === 'browser_type' || toolName === 'browser_navigate'
    if (decision.level === 'deny') {
      return {
        domain: decision.key,
        sensitiveCategory: decision.sensitiveCategory,
        consequential,
        verdict: 'deny',
        reason: `你已拒绝过对 ${decision.key} 的浏览器操作（本次会话内有效）。如需重新允许，请在下次审批中选择允许。`,
        elementLabel
      }
    }
    // 决定性动作命中：豁免一切记忆放行，逐次确认。语义精确到元素文本，
    // 该确认不可豁免——否则「总是允许 zhihu.com」会连「发布」按钮一起放行。
    if (consequential && (toolName === 'browser_click' || toolName === 'browser_type')) {
      return {
        domain: decision.key,
        sensitiveCategory: decision.sensitiveCategory,
        consequential,
        verdict: 'ask',
        elementLabel
      }
    }
    // 授权记忆先于敏感类目判定：用户对敏感域名批准过（会话/永久）同样直接放行，
    // 敏感类目只影响首次审批的叙事文案，不再强制逐次确认。
    if (isWriteLike && (decision.level === 'allow-session' || decision.level === 'allow-always')) {
      return {
        domain: decision.key,
        sensitiveCategory: decision.sensitiveCategory,
        consequential,
        verdict: 'allow',
        elementLabel
      }
    }
    return {
      domain: decision.key,
      sensitiveCategory: decision.sensitiveCategory,
      consequential,
      verdict: 'ask',
      elementLabel
    }
  }

  /** 审批结果回写：allow → 会话放行，always → 永久放行，deny → 会话拒绝。 */
  private recordGrantDecision(toolName: string, args: Record<string, unknown>, decision: 'allow' | 'always' | 'deny'): void {
    if (!toolName.startsWith('browser_')) return
    const url = this.resolveUrlForToolArgs(toolName, args)
    if (!url || !/^https?:\/\//i.test(url)) return
    this.grants.record(url, decision)
  }

  public grantSnapshotForDebug(): ReturnType<DomainGrantRegistry['snapshot']> {
    return this.grants.snapshot()
  }
}

// ───────────────────────────── 单例 ─────────────────────────────

let serviceInstance: BrowserUseService | null = null

export function initBrowserUseService(deps: BrowserUseServiceDeps): BrowserUseService {
  if (!serviceInstance) {
    serviceInstance = new BrowserUseService(deps)
  }
  return serviceInstance
}

export function getBrowserUseService(): BrowserUseService | null {
  return serviceInstance
}
