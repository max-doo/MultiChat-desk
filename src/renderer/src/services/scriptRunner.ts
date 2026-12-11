// 可运行脚本的一键执行编排（文档工作台）。
//
// 入口：文件树右键「在终端中运行」、代码编辑器头部运行/终止按钮。
// 执行载体：复用侧边终端面板的 PTY 标签——输出全程可见、退出后留档可复查，
// 不经 Agent 权限链（与用户手动在终端键入执行完全等价）。
//
// 设计要点：
// - 启动命令经 bootCommandRegistry 模块级登记表投递（启动命令不持久化是
//   刻意安全决策，不能进 tab 快照）；spawn 代际守卫天然消化 StrictMode
//   双挂载，不存在外部订阅 sessionId 写命令的抢跑/漏写竞态。
// - 终止 = terminal.kill，主进程 kill 语义是杀进程树（Windows taskkill /T），
//   dev server 的子进程链一并终结。
// - 重跑 = 杀掉旧会话后替换标签（不留下死标签），新标签全新输出。
// - 手动关闭运行中标签/手动重开终端会话的场景，经 store 订阅追踪 sessionId
//   变化与 terminal:exit 事件收敛状态，运行登记表不做持久化。
import { create } from 'zustand'
import type { TerminalShellId } from '../../../shared/types/terminal'
import type { FreeTerminalTab } from '../../../shared/types/freeWorkbench'
import { nextFreeId } from '../../../shared/utils/freeLayout'
import { getLegacyWorkbenchStoreApi } from '../store/workbenchPaneContext'
import { webTabPathOf } from '../store/workbenchStore'
import { registerTabBootCommand } from '../components/pane-surfaces/terminal/bootCommandRegistry'

export type ScriptRunStatus = 'launching' | 'running' | 'exited' | 'stopped'

export interface ScriptRunRecord {
  status: ScriptRunStatus
  panelId: string | null
  tabId: string | null
  sessionId: string | null
  startedAt: number
  exitCode: number | null
  /** 拦截链生成的过滤副本（工作区相对路径）；随会话退出/记录更替清扫 */
  copyRelativePath?: string
  /** 副本所属工作区：退出清扫发生在任意时刻，不能用"当前工作区"——用户可能已切换 */
  copyWorkspaceRoot?: string
}

interface ScriptRunState {
  /** 归一化绝对路径 → 最近一次运行记录（仅内存态） */
  records: Record<string, ScriptRunRecord>
}

export const useScriptRunStore = create<ScriptRunState>(() => ({ records: {} }))

function patchRecord(key: string, patch: Partial<ScriptRunRecord>): void {
  useScriptRunStore.setState((state) => {
    const current = state.records[key]
    if (!current) return state
    return { records: { ...state.records, [key]: { ...current, ...patch } } }
  })
}

function putRecord(key: string, record: ScriptRunRecord): void {
  useScriptRunStore.setState((state) => ({ records: { ...state.records, [key]: record } }))
}

/** Windows 绝对路径归一化（盘符/分隔符/大小写），作为登记表键 */
export function normalizeScriptKey(absolutePath: string): string {
  const normalized = absolutePath.replace(/\//g, '\\')
  return window.api.platform === 'win32' ? normalized.toLowerCase() : normalized
}

// ---------------------------------------------------------------------------
// 脚本类型判定与启动命令构造
// ---------------------------------------------------------------------------

interface ScriptRunPlan {
  shell: TerminalShellId
  command: string
}

/** cmd 行内引用：批处理路径不含 " 字符（NTFS 允许但现实中不存在，无法转义） */
function cmdQuote(path: string): string {
  return `"${path}"`
}

/** POSIX shell 引用：单引号内双写转义 */
function posixQuote(path: string): string {
  return `'${path.replace(/'/g, "'\\''")}'`
}

function extOf(fileName: string): string {
  const idx = fileName.lastIndexOf('.')
  return idx === -1 ? '' : fileName.slice(idx).toLowerCase()
}

function baseName(absolutePath: string): string {
  const parts = absolutePath.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? absolutePath
}

function dirName(absolutePath: string): string {
  const isWindows = window.api.platform === 'win32'
  const normalized = isWindows ? absolutePath.replace(/\//g, '\\') : absolutePath.replace(/\\/g, '/')
  const sep = isWindows ? '\\' : '/'
  const idx = normalized.lastIndexOf(sep)
  return idx === -1 ? normalized : normalized.slice(0, idx)
}

/**
 * 构造脚本的终端启动计划；不可运行返回 null。
 * - Windows 上 .bat/.cmd 必须经 cmd 解释；.ps1 经 powershell 内层命令行
 *   （-ExecutionPolicy Bypass 限定本次调用，不修改用户全局执行策略）；
 *   .js/.py 走 cmd 父 shell + PATH 解释器，覆盖依赖解释器安装的前提：
 *   python/node 不在 PATH 时终端里直接报「不是内部或外部命令」，
 *   用户可读到原因并手动处理，比前置探测更透明。
 * - POSIX 上按扩展名映射解释器；进对应登录 shell 后执行脚本文件，
 *   保持脚本退出后 shell 存活可交互。
 */
export function resolveScriptRunPlan(fileName: string, absolutePath: string): ScriptRunPlan | null {
  const ext = extOf(fileName)
  const isWindows = window.api.platform === 'win32'
  if (isWindows) {
    switch (ext) {
      case '.bat':
      case '.cmd':
        // call 保证脚本退出后回到 cmd 交互循环
        return { shell: 'cmd', command: `call ${cmdQuote(absolutePath)}` }
      case '.ps1':
        return {
          shell: 'powershell',
          command: `powershell -NoProfile -ExecutionPolicy Bypass -File ${cmdQuote(absolutePath)}`
        }
      case '.js':
      case '.mjs':
      case '.cjs':
        return { shell: 'cmd', command: `node ${cmdQuote(absolutePath)}` }
      case '.py':
      case '.pyw':
        return { shell: 'cmd', command: `python ${cmdQuote(absolutePath)}` }
      // .sh/.bash 在 Windows 上不开放：TerminalService 对 Windows 的 bash 预设
      // 静默回退 powershell（git-bash 需显式 executable 指定，超出脚本运行
      // 编排的最小充分复杂度），误判可运行会比缺失入口更糟
      default:
        return null
    }
  }
  switch (ext) {
    case '.sh':
    case '.bash':
      return { shell: 'bash', command: `bash ${posixQuote(absolutePath)}` }
    case '.zsh':
      return { shell: 'zsh', command: `zsh ${posixQuote(absolutePath)}` }
    case '.ps1':
      return { shell: 'pwsh', command: `pwsh -NoProfile -File ${posixQuote(absolutePath)}` }
    case '.js':
    case '.mjs':
    case '.cjs':
      return { shell: 'bash', command: `node ${posixQuote(absolutePath)}` }
    case '.py':
    case '.pyw':
      return { shell: 'bash', command: `python3 ${posixQuote(absolutePath)}` }
    default:
      return null
  }
}

/** 文件名是否属于可运行脚本（供 UI 决定按钮/菜单项是否出现） */
export function isRunnableScriptFile(fileName: string): boolean {
  // 与 resolveScriptRunPlan 同一判定域：用占位路径探测扩展名是否命中
  return resolveScriptRunPlan(fileName, 'x') !== null
}

// ---------------------------------------------------------------------------
// 浏览器呼起拦截链（方案 B）
//
// 背景：launcher 类脚本的惯例收尾是 `start "" http://127.0.0.1:PORT/`——
// cmd 的 start 是内建命令直接 ShellExecute 系统默认浏览器，进程内无法拦截，
// PATH/环境变量 shim 全部无效。唯一可行接管点是**文本级改写**：
// 把启动 loopback 地址的浏览器调用行替换为注释写入隐藏副本，执行副本；
// 再在渲染层探测端口就绪后用工作台浏览器面板打开该地址（经既有
// tryOpenInBrowserSlot 外链路由），实现"脚本起服务 → 页面进面板"的单开体验。
//
// 字节级操作不做文本解码：GBK 编码的中文批处理在非 ASCII 字节上原样透传，
// 模式匹配只碰 ASCII 片段（launch 命令与 http URL 恒为 ASCII）。
// ---------------------------------------------------------------------------

const INTERCEPT_MARKER = '[multideck] browser launch intercepted:'

interface InterceptScanResult {
  /** 拦截命中的待打开 URL（面板落地用，已归一化 loopback） */
  urls: string[]
  /** 改写后的完整字节（无命中时为 null，执行原文件） */
  bytes: Uint8Array | null
  hitCount: number
}

function bytesToLatin1(bytes: Uint8Array): string {
  let out = ''
  const CHUNK = 8192
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return out
}

function latin1ToBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff
  return bytes
}

/** URL 字符白名单：保守到引号/空白/圆括号为止；方括号保留（IPv6 host [::1] 需要，
 *  脚本语境下裸 `]` 收尾的 URL 书写几乎不存在）；& 纳入（query 串常见），
 *  cmd 行尾控制符 | < > 排除 */
const URL_PATTERN = 'https?://[^\\s"\'<>|)]+'

/** loopback 主机名归一化：0.0.0.0/::1 不可作为浏览目标，统一改写 127.0.0.1 */
function normalizeLoopbackUrl(raw: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }
  const host = parsed.hostname.toLowerCase()
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '0.0.0.0' && host !== '[::1]') {
    return null
  }
  if (host === '0.0.0.0' || host === '[::1]') {
    parsed.hostname = '127.0.0.1'
  }
  return parsed.href
}

function launchPatternForExt(ext: string): RegExp | null {
  // latin1 视图上按行匹配：行首允许前导空白与批处理 @ 前缀；
  // 关键词需 token 边界（startx/start-server 不误伤）且其后存在 loopback URL。
  // ps 的 start 语义是 Start-Process 别名，批处理的 start 是 cmd 内建——按扩展名分派。
  switch (ext) {
    case '.bat':
    case '.cmd':
      return new RegExp(`^[ \\t]*@?(?:start|explorer(?:\\.exe)?)(?:\\s|\\.exe\\s)[^\r\n]*?(${URL_PATTERN})`, 'i')
    case '.ps1':
      return new RegExp(`^[ \\t]*(?:start(?:-process)?|invoke-item|ii|explorer(?:\\.exe)?)\\s[^\r\n]*?(${URL_PATTERN})`, 'i')
    case '.sh':
    case '.bash':
    case '.zsh':
      return new RegExp(`^[ \\t]*(?:xdg-open|open)\\s[^\r\n]*?(${URL_PATTERN})`, 'i')
    default:
      return null
  }
}

function commentPrefixForExt(ext: string): string {
  return ext === '.bat' || ext === '.cmd' ? 'rem ' : '# '
}

// —— start /min 服务器启动的内联改写（bat/cmd 限定）——
//
// launcher 脚本用 `start "标题" /min node server.mjs` 把服务器分离到另一个
// 最小化窗口运行：输出不进本终端（URL 不可见、只能靠网络轮询探测——延迟高）、
// 进程脱离 PTY 进程树（一键终止漏杀成孤儿）。批处理里 start 的可分离窗口标记
// 是 /min /max；命中这两个标记 + 解释器白名单 token 的行改写为内联调用——
// 输出回流终端（URL 立即可探测）、进程留在 PTY 树内可终止，行为与
// "启动服务并打开页面"的 launcher 意图一致。
const SERVER_INTERPRETER_TOKENS =
  '(?:node(?:\\.exe)?|python(?:\\.exe|3)?(?:\\.exe)?|py(?:\\.exe)?|npm|npx|pnpm|yarn|bun|deno|vite)'

function serverLaunchPatternForExt(ext: string): RegExp | null {
  if (ext !== '.bat' && ext !== '.cmd') return null
  // 结构：可选 if errorlevel 条件前缀 + start + 若干 flag + 可选引号标题 + 解释器 token + 行余。
  // `if errorlevel 1 start "x" /min node server.mjs` 是 launcher 脚本的标配写法
  // （已运行则跳过的守护），改写时条件前缀原位保留：if errorlevel 1 node server.mjs
  // cmd 对 flags/引号标题的顺序宽容（"title" /min 与 /min "title" 都合法），
  // 用正向前瞻确认 /min 或 /max 存在于前缀段，flags 与标题宽松吞掉。
  // 行尾 \r 兼容：按 \n 切行后 CRLF 文件的行尾残留 \r，$ 锚不能落在 \r 之前，
  // 捕获组内排除 \r 后允许一个可选的 \r 收尾
  return new RegExp(
    `^[ \\t]*@?((?:if\\s+(?:not\\s+)?errorlevel\\s+\\d+\\s+)?)start\\s+(?=(?:\\/[A-Za-z]+[ \\t]+|"[^"]*"[ \\t]+)*\\/(?:min|max)(?:i|imize)?[ \\t\\b])(?:\\/[A-Za-z]+[ \\t]+|"[^"]*"[ \\t]+)+(${SERVER_INTERPRETER_TOKENS}\\b[^\\r\\n]*)\\r?$`,
    'i'
  )
}

/**
 * 字节级扫描并改写浏览器呼起行。
 * 行切分按 \n（\r 留在行尾原样保留）；命中行替换为注释标记 + 原始行字节，
 * 保留证据便于用户比对副本内容。
 * 另含 start /min 服务器启动的内联改写（独立通道，见 serverLaunchPatternForExt）。
 */
export function scanAndFilterBrowserLaunches(content: Uint8Array, fileName: string): InterceptScanResult {
  const ext = extOf(fileName)
  const pattern = launchPatternForExt(ext)
  const serverPattern = serverLaunchPatternForExt(ext)
  if (!pattern && !serverPattern) return { urls: [], bytes: null, hitCount: 0 }
  const empty: InterceptScanResult = { urls: [], bytes: null, hitCount: 0 }
  const text = bytesToLatin1(content)
  const lines = text.split('\n')
  const urls: string[] = []
  const seen = new Set<string>()
  const prefix = commentPrefixForExt(ext) + INTERCEPT_MARKER + ' '
  const inlinePrefix = commentPrefixForExt(ext) + '[multideck] server launch inlined: '
  let hitCount = 0
  let changed = false
  const rewritten = lines.map((line) => {
    if (pattern) {
      const match = line.match(pattern)
      if (match) {
        const url = normalizeLoopbackUrl(match[1])
        if (url) {
          hitCount += 1
          changed = true
          if (!seen.has(url)) {
            seen.add(url)
            urls.push(url)
          }
          // 批处理 rem 行在行首才合法注释——保留原行前导空白之外的行首语义，
          // 用前缀整体覆盖（行首空白/@ 一并吞掉，注释行不需要对齐语义）
          return prefix + line.replace(/^[ \t]*@?/, '')
        }
      }
    }
    if (serverPattern) {
      const serverMatch = line.match(serverPattern)
      if (serverMatch) {
        hitCount += 1
        changed = true
        // 内联重写：前一行插入 rem 证据注释（批处理插行安全：行号无语义、
        // if/for 单行复合语句不受影响），原行替换为解释器直接调用。
        // @ 前缀抑制命令回显（批处理惯例）；exe 调用不需要 call——
        // call 仅用于批处理间互调。行尾 \r 与行首空白原样保留。
        const leadingWhitespace = line.match(/^[ \t]*/)?.[0] ?? ''
        const inlineCall = serverMatch[2].replace(/\r$/, '')
        const carriageReturn = line.endsWith('\r') ? '\r' : ''
        const evidence = `${inlinePrefix}${line.replace(/^[ \t]*@?/, '').replace(/\r$/, '')}`
        // 元素内嵌 \n 充当证据行与命令行的分隔（join 会再补一个 \n 给命令行）；
        // 证据行尾的 \r 与文件 CRLF/LF 风格一致
        const conditionalPrefix = serverMatch[1] ?? ''
        return `${evidence}${carriageReturn}\n${leadingWhitespace}@${conditionalPrefix}${inlineCall}${carriageReturn}`
      }
    }
    return line
  })
  if (!changed) return empty
  return { urls, bytes: latin1ToBytes(rewritten.join('\n')), hitCount }
}

// —— 副本生命周期：命名、写入、清扫 ——

const COPY_PREFIX = '.__mdrun-'
/** 清扫安全窗：超过此时长的残留副本视为崩溃孤儿；活跃会话的副本天然在此窗口内受活跃记录保护 */
const STALE_COPY_MS = 60 * 1000

function copyNameFor(fileName: string): string {
  const ext = extOf(fileName)
  const base = fileName.slice(0, fileName.length - ext.length)
  const sanitized = base.replace(/[\\/:*?"<>|\s]/g, '-').slice(0, 40) || 'script'
  return `${COPY_PREFIX}${sanitized}-${Math.random().toString(16).slice(2, 8)}${ext}`
}

function relativeDirOf(relativePath: string): string {
  const idx = relativePath.lastIndexOf('/')
  return idx === -1 ? '' : relativePath.slice(0, idx)
}

function relativeJoin(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name
}

function deleteCopyFile(workspaceRoot: string, copyRelativePath: string): void {
  void window.api.workbench
    .deleteFileRaw(workspaceRoot, copyRelativePath)
    .catch(() => undefined)
}

/** 目录级残留清扫（每目录每次会话一次）：崩溃孤儿副本在下次运行时清除；
 *  活跃副本（任一记录的 copyRelativePath）与近一分钟内的新副本跳过 */
const sweptDirs = new Set<string>()

function sweepStaleCopies(workspaceRoot: string, dirRelative: string): void {
  const key = `${workspaceRoot}::${dirRelative}`
  if (sweptDirs.has(key)) return
  sweptDirs.add(key)
  void window.api.workbench
    .listDirNames(workspaceRoot, dirRelative)
    .then((result) => {
      if (!result.success || !result.data) return
      const activeCopies = new Set(
        Object.values(useScriptRunStore.getState().records)
          .map((record) => record.copyRelativePath)
          .filter((value): value is string => Boolean(value))
      )
      const now = Date.now()
      for (const name of result.data) {
        if (!name.startsWith(COPY_PREFIX)) continue
        const rel = relativeJoin(dirRelative, name)
        if (activeCopies.has(rel)) continue
        void window.api.workbench
          .statFile(workspaceRoot, rel)
          .then((statResult) => {
            if (!statResult.success || !statResult.data) return
            if (now - statResult.data.mtime < STALE_COPY_MS) return
            deleteCopyFile(workspaceRoot, rel)
          })
          .catch(() => undefined)
      }
    })
    .catch(() => undefined)
}

// —— 端口探测与面板打开 ——

const PROBE_DEADLINE_MS = 30000
const PANEL_URL_CAP = 3

/** 全局探测去重：静态扫描与输出流探测共享同一 URL 在一次打开流程中只触发一次；
 *  流程结束（就绪打开/超时兜底）即释放——重跑脚本时可再次触发打开 */
const triggeredUrls = new Set<string>()

function triggerUrlOpen(url: string): void {
  if (triggeredUrls.has(url)) return
  triggeredUrls.add(url)
  void probeAndOpenInEditor(url)
}

/**
 * 探测 URL 就绪后在文档工作台编辑区打开网页标签。
 * 快频启动（前 8 次 350ms 间隔覆盖 vite/webpack 秒级就绪窗口）随后降为
 * 1s 轮询，30s 总窗口兜底。
 * 超时兜底：运行仍活跃时也打开（面板错误页与系统浏览器行为对等，
 * 比静默丢失用户预期的"打开页面"动作更可诊断）。
 */
async function probeAndOpenInEditor(url: string): Promise<void> {
  const deadline = Date.now() + PROBE_DEADLINE_MS
  let attempt = 0
  try {
    for (;;) {
      try {
        // no-cors：只要 TCP/HTTP 层有响应就算就绪（opaque 响应读不到状态码，
        // 但 404/500 同样是"服务活着"——用户要的是页面落在面板里）
        await fetch(url, { mode: 'no-cors', cache: 'no-store', credentials: 'omit' })
        openInterceptedUrlInEditor(url)
        return
      } catch {
        if (Date.now() >= deadline) break
        attempt += 1
        const interval = attempt <= 8 ? 350 : 1000
        await new Promise((resolvePromise) => setTimeout(resolvePromise, interval))
      }
    }
    openInterceptedUrlInEditor(url)
  } finally {
    triggeredUrls.delete(url)
  }
}

/**
 * 拦截 URL 的落地：文档工作台下用户预期是中间编辑区的网页标签
 * （openWebTab 即编辑区标签宿主）；自由工作台等无编辑区网页能力的
 * 场景回退侧边浏览器面板，最终兜底系统浏览器。
 * 编辑区已有同 URL 标签时激活复用而非重复打开（重跑脚本语义）。
 */
function openInterceptedUrlInEditor(url: string): void {
  const state = getLegacyWorkbenchStoreApi().getState()
  const existingEntry = Object.entries(state.editorWebTabs).find(
    ([, snapshot]) => snapshot.url === url
  )
  if (existingEntry) {
    const [existingTabId, snapshot] = existingEntry
    if (!snapshot.isHibernated) {
      void state.activateTab(webTabPathOf(existingTabId))
      return
    }
  }
  if (state.openWebTab(url)) return
  if (state.openExternalInBrowserSlot(url)) return
  void window.api.openExternal(url)
}

// —— 终端输出流的 loopback URL 实时探测 ——
//
// 静态扫描只能发现脚本里写死的 URL；dev server 实际监听的地址与端口
// （vite 端口冲突自动 +1、框架打印的 Local: 行）只有运行时才出现。
// 输出流一出现 loopback URL 立即触发快频探测，比纯网络轮询提前数秒。
// ANSI 控制序列剥离后按行尾窗口匹配；dedupe 由 triggeredUrls 全局承担。

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_PATTERN = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g
const OUTPUT_URL_PATTERN = /https?:\/\/[^\s"'<>|)]+/g
/** 每会话尾部保留窗口：URL 可能跨 data 事件分片，窗口要大于最长 URL */
const OUTPUT_TAIL_CHARS = 4096

const outputTails = new Map<string, string>()
/** 输出流扫描的会话白名单：仅脚本运行编排登记的 PTY；
 *  手动终端里打印 localhost 不应擅开编辑区标签（Ctrl+点击通道保留给用户） */
const scannedSessions = new Set<string>()
let outputListenerAttached = false

function scanOutputForLoopbackUrls(text: string): void {
  OUTPUT_URL_PATTERN.lastIndex = 0
  let match = OUTPUT_URL_PATTERN.exec(text)
  while (match) {
    const url = normalizeLoopbackUrl(match[0])
    if (url) triggerUrlOpen(url)
    match = OUTPUT_URL_PATTERN.exec(text)
  }
}

function ensureOutputListener(): void {
  if (outputListenerAttached) return
  outputListenerAttached = true
  window.api.terminal.onData((payload) => {
    if (!scannedSessions.has(payload.sessionId)) return
    const previous = outputTails.get(payload.sessionId) ?? ''
    const merged = (previous + payload.data).slice(-OUTPUT_TAIL_CHARS)
    outputTails.set(payload.sessionId, merged)
    scanOutputForLoopbackUrls(merged.replace(ANSI_ESCAPE_PATTERN, ''))
  })
  window.api.terminal.onExit((payload) => {
    outputTails.delete(payload.sessionId)
    scannedSessions.delete(payload.sessionId)
  })
}

// ---------------------------------------------------------------------------
// 会话追踪：sessionId 出现/变更与退出事件
// ---------------------------------------------------------------------------

function isActiveRun(record: ScriptRunRecord): boolean {
  return record.status === 'launching' || record.status === 'running'
}

let exitListenerAttached = false

function ensureExitListener(): void {
  if (exitListenerAttached) return
  exitListenerAttached = true
  window.api.terminal.onExit((payload) => {
    const { records } = useScriptRunStore.getState()
    for (const key of Object.keys(records)) {
      const record = records[key]
      if (record.sessionId !== payload.sessionId) continue
      // 终止请求先行落 'stopped'：此处只兜底自然退出/手动杀会话的场景
      if (record.status === 'running' || record.status === 'launching') {
        patchRecord(key, { status: 'exited', exitCode: payload.exitCode })
      }
      // 会话终结即清扫过滤副本：cmd 逐行读取批处理，脚本运行期间副本必须
      // 在盘上存活，只有退出后才能安全删除
      if (record.copyRelativePath) {
        const copyRoot = record.copyWorkspaceRoot ?? getLegacyWorkbenchStoreApi().getState().workspacePath
        if (copyRoot) deleteCopyFile(copyRoot, record.copyRelativePath)
      }
    }
  })
}

/**
 * 订阅指定标签的 sessionId 首次出现（spawn 完成后经 host 回写）。
 * 到达即回写登记表并按需 kill（终止请求先于会话就绪到达的竞态），随后
 * 取消订阅：启动命令一次性消费，手动重开终端会话得到的是不带命令的
 * 全新 shell，不再是本次脚本运行，不应纳入追踪更不能误杀。
 */
function watchTabSession(key: string, panelId: string, tabId: string): void {
  ensureExitListener()
  let lastSeen: string | null = null
  // 终端面板快照引用做早退缓存：workbenchStore 是高频写点（编辑器输入逐键更新），
  // 未触碰终端切片的通知直接跳过对象查找，避免键盘输入期的常驻开销
  let lastPanelSnapshot: unknown = null
  const unsubscribe = getLegacyWorkbenchStoreApi().subscribe(() => {
    const record = useScriptRunStore.getState().records[key]
    // 记录被后续运行覆盖（tabId 换号）或登记清除时收尾
    if (!record || record.tabId !== tabId) {
      unsubscribe()
      return
    }
    const state = getLegacyWorkbenchStoreApi().getState()
    const panelSnapshot = state.panelTerminal[panelId]
    if (panelSnapshot === lastPanelSnapshot) return
    lastPanelSnapshot = panelSnapshot
    const tab = state.panelTerminal[panelId]?.tabs.find((item) => item.id === tabId)
    if (!tab) {
      // 标签被手动关闭：PTY 随组件卸载被杀，exit 事件随后到达收敛状态；
      // 事件因极端时序丢失时这里兜底，记录不会永远卡在 running
      if (isActiveRun(record)) patchRecord(key, { status: 'exited', sessionId: null })
      unsubscribe()
      return
    }
    const sessionId = tab.sessionId ?? null
    if (!sessionId || sessionId === lastSeen) return
    lastSeen = sessionId
    if (!isActiveRun(record)) {
      // 终止/自然退出请求先于会话就绪：到手的会话立即杀掉，命令也已被
      // 首帧写入但 PTY 死掉后进程树被终结，不会留下游离脚本进程
      void window.api.terminal.kill(sessionId).catch(() => undefined)
      patchRecord(key, { sessionId })
      unsubscribe()
      return
    }
    scannedSessions.add(sessionId)
    patchRecord(key, { sessionId, status: 'running' })
    unsubscribe()
  })
}

// ---------------------------------------------------------------------------
// 对外操作
// ---------------------------------------------------------------------------

function joinPath(root: string, relative: string): string {
  const isWindows = window.api.platform === 'win32'
  const sep = isWindows ? '\\' : '/'
  const trimmedRoot = root.replace(/[\\/]+$/, '')
  return `${trimmedRoot}${sep}${relative.replace(/\//g, sep)}`
}

/** 工作区相对路径 → 登记表键（UI 层查询运行状态用，与内部键同一归一化口径） */
export function scriptRunKeyFor(workspacePath: string, relativePath: string): string {
  return normalizeScriptKey(joinPath(workspacePath, relativePath))
}

/**
 * 在终端面板运行脚本（幂等重跑）：已有活动运行时先杀旧会话、替换标签。
 * relativePath 为工作区相对路径；调用方需自行保证文件存在。
 * 返回 false 表示不满足运行前提（无工作区/类型不可运行）。
 */
export async function runScriptFile(relativePath: string): Promise<boolean> {
  const api = getLegacyWorkbenchStoreApi()
  const state = api.getState()
  const workspacePath = state.workspacePath
  if (!workspacePath) return false
  const absolutePath = joinPath(workspacePath, relativePath)
  const fileName = baseName(absolutePath)
  const plan = resolveScriptRunPlan(fileName, absolutePath)
  if (!plan) return false

  // 脏文件先落盘：运行的永远是磁盘内容，编辑器内未保存的改动不静默生效。
  // 保存失败（冲突/只读）不阻塞运行——行为与手动在终端执行一致。
  if (state.activeFilePath === relativePath && state.isDirty) {
    api.getState().flushActiveEditorSync()
    await api.getState().saveActiveFile().catch(() => undefined)
  }

  const panelId = state.ensureTerminalPanel()
  if (!panelId) return false

  const key = normalizeScriptKey(absolutePath)
  const previous = useScriptRunStore.getState().records[key]

  // 浏览器呼起拦截链：扫描脚本中启动 loopback 地址的浏览器调用行，
  // 命中则改写为注释生成隐藏副本并执行副本；URL 探测就绪后面板打开。
  // 任何一环失败（读不到字节/写副本失败）都静默降级为执行原文件——
  // 拦截是增强不是门槛，脚本永远应可运行。
  const scriptDirRelative = relativeDirOf(relativePath)
  const interception = await window.api.workbench
    .readFileBytes(workspacePath, relativePath)
    .then(async (readResult): Promise<{ copyRelativePath?: string; urls: string[] }> => {
      if (!readResult.success || !readResult.data) return { urls: [] }
      const scan = scanAndFilterBrowserLaunches(readResult.data.bytes, fileName)
      if (!scan.bytes || scan.hitCount === 0) return { urls: [] }
      sweepStaleCopies(workspacePath, scriptDirRelative)
      const copyName = copyNameFor(fileName)
      const copyRel = relativeJoin(scriptDirRelative, copyName)
      const writeResult = await window.api.workbench
        .writeFileBytes(workspacePath, copyRel, scan.bytes)
        .catch(() => null)
      if (!writeResult || !writeResult.success) return { urls: [] }
      return { copyRelativePath: copyRel, urls: scan.urls.slice(0, PANEL_URL_CAP) }
    })
    .catch((): { copyRelativePath?: string; urls: string[] } => ({ urls: [] }))
  const copyRelativePath = interception.copyRelativePath
  const interceptedUrls = interception.urls

  // 执行目标：命中拦截时指向副本绝对路径（同目录，%~dp0/cd /d 语义不变）
  let executedAbsolutePath = absolutePath
  if (copyRelativePath) {
    executedAbsolutePath = joinPath(workspacePath, copyRelativePath)
  }
  const executedPlan = copyRelativePath ? resolveScriptRunPlan(fileName, executedAbsolutePath) : plan
  if (!executedPlan) return false

  const shellDir = dirName(absolutePath)
  const tab: FreeTerminalTab = {
    id: nextFreeId('term-tab'),
    shell: executedPlan.shell,
    cwd: shellDir,
    label: fileName
  }
  registerTabBootCommand(tab, executedPlan.command)

  const snapshot = api.getState().panelTerminal[panelId]
  const baseTabs = snapshot?.tabs ?? []

  // 重跑收敛：杀旧会话（幂等，已死则静默失败）+ 原位替换标签。
  // 新标签挂在同 id 位置，保持用户在终端标签条上的视觉锚点稳定。
  let nextTabs: FreeTerminalTab[]
  if (previous?.tabId && baseTabs.some((item) => item.id === previous.tabId)) {
    if (previous.sessionId) {
      void window.api.terminal.kill(previous.sessionId).catch(() => undefined)
    }
    nextTabs = baseTabs.map((item) => (item.id === previous.tabId ? tab : item))
  } else {
    nextTabs = [...baseTabs, tab]
  }
  // 上一次运行的副本着陆清理：cmd 是惰性逐行读取批处理，会话存活期间副本
  // 必须在盘上；旧会话此刻可能尚未真正退出（kill 异步），删除是尽力而为——
  // Windows 文件占用时 rm 静默失败，残留交给下次运行的启动清扫兜底。
  if (previous?.copyRelativePath && previous.copyRelativePath !== copyRelativePath) {
    deleteCopyFile(workspacePath, previous.copyRelativePath)
  }

  api.getState().setPanelTerminal(panelId, { tabs: nextTabs, activeTabId: tab.id })

  putRecord(key, {
    status: 'launching',
    panelId,
    tabId: tab.id,
    sessionId: null,
    startedAt: Date.now(),
    exitCode: null,
    ...(copyRelativePath ? { copyRelativePath, copyWorkspaceRoot: workspacePath } : {})
  })
  watchTabSession(key, panelId, tab.id)
  for (const url of interceptedUrls) {
    triggerUrlOpen(url)
  }
  ensureOutputListener()
  return true
}

/** 一键终止：杀掉运行中的 PTY 进程树；标签保留（输出留档，可经浮层重开） */
export function stopScriptFile(relativePath: string): void {
  const api = getLegacyWorkbenchStoreApi()
  const workspacePath = api.getState().workspacePath
  if (!workspacePath) return
  const absolutePath = joinPath(workspacePath, relativePath)
  const key = normalizeScriptKey(absolutePath)
  const record = useScriptRunStore.getState().records[key]
  if (!record || !isActiveRun(record)) return
  // 状态先落 'stopped'：exit 事件随后到达时按已终止收敛，不再覆写为 exited
  patchRecord(key, { status: 'stopped' })
  if (record.sessionId) {
    void window.api.terminal.kill(record.sessionId).catch(() => undefined)
  }
}

/** 查询脚本当前是否处于活动运行态（供头部按钮渲染 终止/运行 切换） */
export function isScriptActivelyRunning(record: ScriptRunRecord | undefined): boolean {
  return record !== undefined && isActiveRun(record)
}
