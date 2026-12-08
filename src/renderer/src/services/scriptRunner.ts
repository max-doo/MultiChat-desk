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
import { registerTabBootCommand } from '../components/free/terminal/bootCommandRegistry'

export type ScriptRunStatus = 'launching' | 'running' | 'exited' | 'stopped'

export interface ScriptRunRecord {
  status: ScriptRunStatus
  panelId: string | null
  tabId: string | null
  sessionId: string | null
  startedAt: number
  exitCode: number | null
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

  const shellDir = dirName(absolutePath)
  const tab: FreeTerminalTab = {
    id: nextFreeId('term-tab'),
    shell: plan.shell,
    cwd: shellDir,
    label: fileName
  }
  registerTabBootCommand(tab, plan.command)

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

  api.getState().setPanelTerminal(panelId, { tabs: nextTabs, activeTabId: tab.id })

  putRecord(key, {
    status: 'launching',
    panelId,
    tabId: tab.id,
    sessionId: null,
    startedAt: Date.now(),
    exitCode: null
  })
  watchTabSession(key, panelId, tab.id)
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
