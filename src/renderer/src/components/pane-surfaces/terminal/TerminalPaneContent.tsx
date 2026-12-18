// 自由工作台终端面板：多标签 xterm.js 渲染层 + 主进程 TerminalService(node-pty) PTY 会话。
//
// 架构与生命周期：
// - 面板持有多标签（tab = shell + cwd + 可选标签名），每个标签一个独立 PTY 会话
//   与一个常驻 xterm 实例；非活动标签保持挂载仅隐藏（display:none），会话不被
//   打断、输出后台累积——切换是零成本视觉切换。关闭标签/面板才 kill 会话。
// - 顶栏即标签条（Windows Terminal 风格暗色条）：取消独立 header，标签条常显。
//   标签标题按业界终端惯例动态解析：显式 label（启动 Agent 时写入）优先，
//   其次 PTY 内进程经 OSC 0/2（Windows 下 ConPTY 会把控制台标题 API 转成 OSC）
//   上报的运行时标题（如 cmd 的 title 命令、部分 TUI 的标题），最后回退目录名/shell。
//   运行时标题不持久化，随会话存活。hover tooltip 展示终端类型与启动位置。
// - 启动命令不持久化：Agent 标签的启动命令保存在父组件的内存表（bootCommandRef），
//   应用重启后标签恢复为普通 shell（不会偷偷自动执行命令——持久化的 shell/cwd
//   只是位置与类型语义）。
// - 位置（cwd）语义：显式工作区选择写入 tab.cwd 并持久化；未显式选择时 spawn
//   回退布局内首个工作区或主目录。Shell 新标签继承当前活动标签的 cwd（Windows
//   Terminal 惯例）；Agent 启动入口自带目标工作目录（见下）。
// - Agent 启动入口随宿主分两种形态：自由工作台收敛在工作区行的二级菜单（悬停展开，
//   交互对齐 FreePaneContextMenu 的 140ms 防抖级联浮层），先定位工作区、再启动 Agent，
//   cwd 恒为该行的工作区，杜绝静默落到用户主目录；文档工作台工作区由顶栏固定，
//   菜单不提供工作区选择，直接列出可启动的 Agent（cwd 取当前工作区）。
// - 标签溢出管理参照文件面板标签栏（WorkbenchTabBar）：收缩滚动 + 滚轮横滑 +
//   边缘淡出 +「全部标签」计数下拉，活动标签滚出视野时下拉按钮高亮。
// - 快捷键：Ctrl+C/V 按 Windows 终端惯例（有选区复制、无选区放行 ^C 中断）；
//   Ctrl+Shift+M/Esc 补位 Zen 最大化（xterm 的 textarea 使全局快捷键的
//   inEditable 判定失效）；Ctrl+T 新建同配置标签、Ctrl+W 关闭当前标签
//   （Windows Terminal 惯例）；中键点击标签关闭。
// - 超链接：纯文本 http(s) URL 由 @xterm/addon-web-links 探测、程序显式声明的
//   OSC 8 链接由 xterm 内建 linkHandler 接管；两类链接统一 Ctrl/Cmd+点击，
//   经共享外链路由（utils/externalLinkRouting）优先落在应用内浏览器面板/
//   槽位，容器不可用时回退系统浏览器（对齐 Windows Terminal/VS Code 的
//   修饰键惯例；裸点击只执行 Shell 输入语义，不误开链接）。
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import type { FreeTerminalPaneState, FreeTerminalTab } from '../../../../../shared/types/freeWorkbench'
import type { TerminalSessionInfo, TerminalShellId } from '../../../../../shared/types/terminal'
import { nextFreeId } from '../../../../../shared/utils/freeLayout'
import { openExternalLinkInApp } from '../../../utils/externalLinkRouting'
import { AppIcon } from '../../icons/AppIcon'
import WorkspaceDropdownMenu from '../../workbench/WorkspaceDropdownMenu'
import { AgentBrandIcon } from './AgentBrandIcon'
import { useTerminalHost } from './terminalHostContext'
import { consumeTabBootCommand, releaseTabBootCommand } from './bootCommandRegistry'

export interface TerminalPaneContentProps {
  pane: FreeTerminalPaneState
  /** 是否允许关闭面板（最后一个面板不可关） */
  canClose: boolean
  /** header 拖拽把手 pointerdown（PaneHost 的 useFreePaneDrag 注入） */
  onDragPointerDown?: (event: React.PointerEvent) => void
  /** 双击 header 空白处的 Zen 最大化切换 */
  onHeaderDoubleClick?: () => void
  /** 槽位 chrome 注入：类型徽章（标签条最左侧）；自由工作台不传 */
  headerLeading?: React.ReactNode
  /** 槽位 chrome 注入：分栏/关闭按钮（标签条最右侧）；自由工作台不传 */
  headerActions?: React.ReactNode
  /** 知识库紧凑头部：标签条行高对齐 42px chrome */
  kbCompactHeader?: boolean
}

/**
 * Agent TUI 启动项目录：自由工作台经工作区行的二级菜单在指定工作区内启动，
 * 文档工作台在「+」菜单直接列出并启动于当前工作区。
 * candidates 是同一 CLI 的多个可能命令名（agy/antigravity 这类发行名差异），
 * 菜单打开时经 terminal:detect-commands 探测，命中者优先展示。
 */
const AGENT_LAUNCHERS: Array<{ id: string; label: string; candidates: string[] }> = [
  { id: 'codex', label: 'Codex', candidates: ['codex'] },
  { id: 'claude', label: 'Claude Code', candidates: ['claude'] },
  { id: 'pi', label: 'Pi', candidates: ['pi'] },
  { id: 'antigravity', label: 'Antigravity', candidates: ['agy', 'antigravity'] },
  { id: 'opencode', label: 'OpenCode', candidates: ['opencode'] }
]

function agentLauncherForTab(tab: FreeTerminalTab): (typeof AGENT_LAUNCHERS)[number] | undefined {
  return tab.label ? AGENT_LAUNCHERS.find((launcher) => launcher.label === tab.label) : undefined
}

// shell 菜单按平台给出：Windows 是 PowerShell 家族，POSIX 是 zsh/bash/sh。
const IS_WINDOWS = window.api.platform === 'win32'
const SHELL_OPTIONS: Array<{ id: TerminalShellId; label: string }> = IS_WINDOWS
  ? [
      { id: 'powershell', label: 'PowerShell' },
      { id: 'pwsh', label: 'PowerShell 7' },
      { id: 'cmd', label: 'CMD' }
    ]
  : [
      { id: 'zsh', label: 'zsh' },
      { id: 'bash', label: 'Bash' },
      { id: 'sh', label: 'sh' }
    ]

const TERMINAL_THEME = {
  background: '#141414',
  foreground: '#d9d9d9',
  cursor: '#d9d9d9',
  cursorAccent: '#141414',
  selectionBackground: 'rgba(96, 140, 220, 0.35)',
  black: '#141414',
  red: '#e06c75',
  green: '#98c379',
  yellow: '#d19a66',
  blue: '#61afef',
  magenta: '#c678dd',
  cyan: '#56b6c2',
  white: '#b0b0b0',
  brightBlack: '#606060',
  brightRed: '#e06c75',
  brightGreen: '#98c379',
  brightYellow: '#d19a66',
  brightBlue: '#61afef',
  brightMagenta: '#c678dd',
  brightCyan: '#56b6c2',
  brightWhite: '#ffffff'
}

export interface TerminalTabController {
  /** 杀当前 PTY 并按本标签的 shell/cwd/启动命令重开 */
  respawn: () => void
  state: 'spawning' | 'running' | 'exited' | 'error'
  exitCode: number | null
}

function shellLabel(shell: TerminalShellId | null | undefined): string {
  const hit = SHELL_OPTIONS.find((option) => option.id === shell)
  if (hit) return hit.label
  // 兼容 windows 专属 id 在 POSIX 侧的持久化残留（或反向），按名直译
  if (shell === 'powershell') return 'PowerShell'
  if (shell === 'pwsh') return 'PowerShell 7'
  if (shell === 'cmd') return 'CMD'
  if (shell === 'zsh') return 'zsh'
  if (shell === 'sh') return 'sh'
  if (shell === 'bash') return 'Bash'
  return 'Shell'
}

function cwdFolderName(cwd: string | null): string | null {
  if (!cwd) return null
  const parts = cwd.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] || null
}

function tabDisplayLabel(tab: FreeTerminalTab): string {
  if (tab.label) return tab.label
  const folder = cwdFolderName(tab.cwd)
  return folder ?? shellLabel(tab.shell)
}

/** 链接激活判定：Ctrl（Windows/Linux）或 Cmd（macOS）按住时的点击，对齐 Windows Terminal/VS Code 惯例 */
function isLinkActivationEvent(event: MouseEvent): boolean {
  return event.ctrlKey || event.metaKey
}

/**
 * 控制台默认标题过滤：ConPTY 会把控制台初始标题（shell exe 的完整路径，
 * 如 C:\WINDOWS\System32\...\powershell.exe）也作为 OSC 标题转发——它没有
 * 信息增量，Windows Terminal 同样不把它当标签标题。判定为完整 exe 路径或
 * 裸 exe 文件名时视为非真实标题，回退到目录/shell 语义；而 pwsh 启动时设的
 * "PowerShell"、cmd 的 title 命令、TUI 上报的标题（无路径形态）照常生效。
 */
function isConsoleDefaultTitle(title: string): boolean {
  if (/\.exe$/i.test(title) && (title.includes('\\') || title.includes('/'))) return true
  return /^(powershell|pwsh|cmd|bash|zsh|sh)\.exe$/i.test(title)
}

/** 显式 label（Agent 启动写入）> OSC 运行时标题 > 目录名 > shell 类型 */
function resolveTabTitle(tab: FreeTerminalTab, oscTitle: string | undefined): string {
  if (tab.label) return tab.label
  if (oscTitle && !isConsoleDefaultTitle(oscTitle)) return oscTitle
  return tabDisplayLabel(tab)
}

/**
 * 单个标签的会话与 xterm 装配器：一个标签一个 hook 实例。
 * 会话生命周期与标签组件实例绑定（挂载 spawn、卸载 kill）。
 * StrictMode 双挂载下第一次 spawn 会被卸载 cleanup 取消/回收，
 * gen 代际计数保证最终只有一个活会话。
 */
function useTerminalSession(
  paneId: string,
  tab: FreeTerminalTab,
  bootCommand: string | null,
  containerRef: React.RefObject<HTMLDivElement | null>,
  onOscTitle: ((title: string | null) => void) | null
): TerminalTabController {
  const host = useTerminalHost()
  const [state, setState] = useState<TerminalTabController['state']>('spawning')
  const [exitCode, setExitCode] = useState<number | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const spawnGenRef = useRef(0)
  const onOscTitleRef = useRef(onOscTitle)
  useEffect(() => {
    onOscTitleRef.current = onOscTitle
  }, [onOscTitle])

  const spawn = useCallback(async (): Promise<void> => {
    const gen = ++spawnGenRef.current

    // 先杀旧会话（respawn 路径）；首挂载时无旧会话，no-op
    const oldSessionId = sessionIdRef.current
    sessionIdRef.current = null
    if (oldSessionId) {
      void window.api.terminal.kill(oldSessionId).catch(() => undefined)
    }

    setState('spawning')
    setExitCode(null)
    // 重开会话时清掉上一轮进程上报的运行时标题，回到类型/目录兜底
    onOscTitleRef.current?.(null)
    const term = termRef.current
    if (!term) return
    term.reset()
    const fit = fitRef.current
    const dims = fit?.proposeDimensions()
    const cwd = tab.cwd ?? host.preferredVaultPath() ?? undefined
    let result: { success: boolean; data?: TerminalSessionInfo; error?: string }
    try {
      result = await window.api.terminal.create({
        shell: tab.shell ?? undefined,
        cwd,
        cols: dims?.cols,
        rows: dims?.rows
      })
    } catch (error) {
      result = { success: false, error: error instanceof Error ? error.message : String(error) }
    }

    // 代际校验：此期间发生了 respawn 或卸载，本次结果作废并立即回收会话
    if (gen !== spawnGenRef.current) {
      if (result.success && result.data) {
        void window.api.terminal.kill(result.data.id).catch(() => undefined)
      }
      return
    }
    if (!result.success || !result.data) {
      term.writeln(`\x1b[31m终端启动失败：${result.error || '未知错误'}\x1b[0m`)
      setState('error')
      return
    }
    sessionIdRef.current = result.data.id
    setState('running')
    // sessionId 回写标签状态：知识库面板的进程树查询按会话寻址
    //（宿主可选钩子；free 宿主不实现即无写入，行为零变化）。
    // 持久化快照里的陈旧 id 在查询失败时按「已死」处理，天然兼容应用重启。
    host.writeTabSessionId?.(tab.id, result.data.id)
    if (dims) {
      void window.api.terminal.resize(result.data.id, dims.cols, dims.rows).catch(() => undefined)
    }
    term.focus()
    // 启动命令与手动键入等价：写一行 + 回车。
    // 首帧 shell 还没进入输入循环也无妨——ConPTY 输入管道有缓冲。
    // 注册表命令优先（外部编排层：脚本运行等模块级登记，一次性消费）；
    // 组件内 bootCommandsRef 路径（Agent 启动菜单）语义不变。
    const effectiveBootCommand = consumeTabBootCommand(tab) ?? bootCommand
    if (effectiveBootCommand) {
      void window.api.terminal.write(result.data.id, `${effectiveBootCommand}\r`).catch(() => undefined)
    }
  }, [tab.shell, tab.cwd, bootCommand, host])

  const respawn = useCallback((): void => {
    void spawn()
  }, [spawn])

  // xterm 实例装配（一次性）：构造 + 打开 + 输入输出/快捷键/尺寸联动
  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", Menlo, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 5000,
      cursorBlink: true,
      theme: TERMINAL_THEME,
      // OSC 8 链接：xterm 默认弹 confirm + window.open，这里接管为系统浏览器 + 修饰键门槛
      linkHandler: {
        activate: (event, uri) => {
          if (isLinkActivationEvent(event)) openExternalLinkInApp(uri)
        }
      }
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    // 纯文本 http(s) URL 探测：handler 与 OSC 8 同一修饰键门槛与出口
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        if (isLinkActivationEvent(event)) openExternalLinkInApp(uri)
      })
    )
    termRef.current = term
    fitRef.current = fit

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      // 复制粘贴的平台修饰键：Windows/Linux 用 Ctrl（Windows Terminal 惯例），
      // macOS 用 Cmd——Ctrl+C 在 mac 终端语义里永远是 ^C 中断，绝不劫持。
      const isMac = window.api.platform === 'darwin'
      const modCopyPaste = isMac ? event.metaKey : event.ctrlKey
      // Cmd/Ctrl+C：有选区时复制，无选区放行（^C 中断语义）
      if (modCopyPaste && !event.shiftKey && !event.altKey && (event.key === 'c' || event.key === 'C')) {
        const selection = term.getSelection()
        if (selection) {
          void navigator.clipboard.writeText(selection).catch(() => undefined)
          term.clearSelection()
          return false
        }
        // macOS 上 Cmd+C 无选区时也消费掉：Cmd 系按键本就不该落入 shell；
        // Ctrl+C（Windows）无选区必须放行以保留 ^C 中断。
        return isMac ? false : true
      }
      // Cmd/Ctrl+V：粘贴。必须 preventDefault——mac 上 Cmd+V 对 xterm 隐藏 textarea
      // 是原生粘贴键，不拦截会触发浏览器默认粘贴（paste 事件也被 xterm 写入 pty），
      // 与这里的自定义写入形成双重粘贴。
      if (modCopyPaste && !event.shiftKey && !event.altKey && (event.key === 'v' || event.key === 'V')) {
        event.preventDefault()
        void navigator.clipboard
          .readText()
          .then((text) => {
            if (!text) return
            const sessionId = sessionIdRef.current
            if (sessionId) void window.api.terminal.write(sessionId, text).catch(() => undefined)
          })
          .catch(() => undefined)
        return false
      }
      // Cmd/Ctrl+Shift+M / Esc：xterm 的 textarea 让全局快捷键的 inEditable 判定失效，在此补位
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && (event.key === 'M' || event.key === 'm')) {
        host.toggleMaximize(paneId)
        return false
      }
      if (event.key === 'Escape') {
        // 仅在确有最大化被清空时才消费按键；否则放行给 shell（vim/less 需要 Esc）
        if (host.clearMaximizeIfActive()) return false
        return true
      }
      return true
    })

    const inputDisposable = term.onData((data) => {
      const sessionId = sessionIdRef.current
      if (sessionId) void window.api.terminal.write(sessionId, data).catch(() => undefined)
    })

    // OSC 0/2 运行时标题 → 父级标签条（Windows 下 cmd title / 控制台标题 API
    // 会经 ConPTY 转译为 OSC 序列，TUI 应用也可直接上报）
    const titleDisposable = term.onTitleChange((title) => {
      const trimmed = title.trim()
      if (!trimmed) return
      onOscTitleRef.current?.(trimmed)
    })

    term.open(container)
    // open 后容器才有真实尺寸；此刻 fit 一次，后续交给 ResizeObserver。
    // 非活动标签容器 display:none（尺寸为 0）时跳过 fit——恢复可见时 RO 触发。
    const fitSafely = (): void => {
      if (!fitRef.current || !termRef.current) return
      if (container.clientWidth < 8 || container.clientHeight < 8) return
      try {
        fit.fit()
      } catch {
        // xterm 在尺寸临界态偶发抛错——忽略本轮，下一轮 RO 回调会重试
        return
      }
      const sessionId = sessionIdRef.current
      if (sessionId) {
        void window.api.terminal.resize(sessionId, term.cols, term.rows).catch(() => undefined)
      }
    }
    fitSafely()

    let resizeRaf = 0
    const observer = new ResizeObserver(() => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf)
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0
        fitSafely()
      })
    })
    observer.observe(container)

    // PTY 输出 → xterm；退出 → 状态置 exited + 终态提示
    const offData = window.api.terminal.onData((payload) => {
      if (sessionIdRef.current === payload.sessionId) {
        termRef.current?.write(payload.data)
      }
    })
    const offExit = window.api.terminal.onExit((payload) => {
      if (sessionIdRef.current !== payload.sessionId) return
      sessionIdRef.current = null
      setState('exited')
      setExitCode(payload.exitCode)
      termRef.current?.writeln(`\r\n\x1b[90m—— 进程已退出 (code ${payload.exitCode}) ——\x1b[0m`)
    })

    void spawn()

    return () => {
      spawnGenRef.current += 1
      observer.disconnect()
      if (resizeRaf) cancelAnimationFrame(resizeRaf)
      inputDisposable.dispose()
      titleDisposable.dispose()
      offData()
      offExit()
      const sessionId = sessionIdRef.current
      sessionIdRef.current = null
      if (sessionId) {
        void window.api.terminal.kill(sessionId).catch(() => undefined)
      }
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
    // xterm/会话生命周期与标签组件实例绑定，只随挂载装配一次；
    // 标签 id 永不变化，依赖安全
  }, [])

  return { respawn, state, exitCode }
}

interface TerminalTabSessionProps {
  paneId: string
  tab: FreeTerminalTab
  bootCommand: string | null
  visible: boolean
  onOscTitle: (tabId: string, title: string | null) => void
}

/** 单个标签页：xterm 容器 + 退出态重开浮层。非活动时 display:none 保活挂载。 */
function TerminalTabSession({
  paneId,
  tab,
  bootCommand,
  visible,
  onOscTitle
}: TerminalTabSessionProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const handleOscTitle = useCallback(
    (title: string | null): void => {
      onOscTitle(tab.id, title)
    },
    [onOscTitle, tab.id]
  )
  const controller = useTerminalSession(paneId, tab, bootCommand, containerRef, handleOscTitle)

  return (
    <div className="absolute inset-0 bg-terminal-canvas" style={{ display: visible ? undefined : 'none' }}>
      <div ref={containerRef} className="absolute inset-0 px-2 py-1.5 overflow-hidden" />
      {visible && controller.state === 'exited' && (
        <div className="absolute inset-x-0 bottom-3 flex justify-center pointer-events-none">
          <button
            type="button"
            onClick={() => controller.respawn()}
            className="pointer-events-auto px-3 py-1.5 rounded-lg bg-surface-hover backdrop-blur-sm text-fg-primary text-body hover:bg-surface-active transition-colors"
          >
            重开终端
          </button>
        </div>
      )}
    </div>
  )
}

interface TerminalLaunchMenuProps {
  onNewTab: (config: { shell?: TerminalShellId | null; cwd?: string | null; bootCommand?: string; label?: string }) => void
  /** 当前活动标签的 cwd（新 shell/agent 标签继承位置） */
  currentCwd: string | null
}

/** header 的「+」菜单：Shell + 工作区（悬停展开 Agent 二级菜单，自由工作台）或 Shell + Agent（文档工作台） */
function TerminalLaunchMenu({ onNewTab, currentCwd }: TerminalLaunchMenuProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const close = useCallback(() => setOpen(false), [])
  // 安装探测：菜单首次打开时查一次（where.exe 并行 ~100ms）；
  // 探测结果是"主进程 PATH 下命令可解析"这一个比特。
  const [availability, setAvailability] = useState<Record<string, string | false>>({})
  const [defaultVault, setDefaultVault] = useState<string | null>(null)
  const host = useTerminalHost()
  const supportsWorkspacePicker = host.supportsWorkspacePicker
  // 工作区行的 Agent 二级菜单：悬停展开、移出延迟关闭（140ms 与 FreePaneContextMenu 一致）
  const [agentSubmenu, setAgentSubmenu] = useState<{ cwd: string; rect: DOMRect } | null>(null)
  const submenuCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const cancelSubmenuCloseTimer = useCallback((): void => {
    if (submenuCloseTimerRef.current) {
      clearTimeout(submenuCloseTimerRef.current)
      submenuCloseTimerRef.current = null
    }
  }, [])

  const scheduleCloseSubmenu = useCallback((): void => {
    cancelSubmenuCloseTimer()
    submenuCloseTimerRef.current = setTimeout(() => setAgentSubmenu(null), 140)
  }, [cancelSubmenuCloseTimer])

  useEffect(() => cancelSubmenuCloseTimer, [cancelSubmenuCloseTimer])
  // 菜单整体关闭时子菜单一并收起
  useEffect(() => {
    if (!open) {
      cancelSubmenuCloseTimer()
      setAgentSubmenu(null)
    }
  }, [open, cancelSubmenuCloseTimer])

  useEffect(() => {
    if (!open) return
    const allCandidates = AGENT_LAUNCHERS.flatMap((launcher) => launcher.candidates)
    let alive = true
    void window.api.terminal
      .detectCommands(allCandidates)
      .then((result) => {
        if (!alive || !result.success || !result.data) return
        const next: Record<string, string | false> = {}
        for (const launcher of AGENT_LAUNCHERS) {
          next[launcher.id] = launcher.candidates.find((candidate) => result.data?.[candidate]) ?? false
        }
        setAvailability(next)
      })
      .catch(() => undefined)
    if (supportsWorkspacePicker) {
      void window.api.workbench
        .getDefaultWorkspace()
        .then((result) => {
          if (alive && result.success && result.data?.path) setDefaultVault(result.data.path)
        })
        .catch(() => undefined)
    }
    return () => {
      alive = false
    }
  }, [open, supportsWorkspacePicker])

  const normalizeKey = (value: string | null | undefined): string =>
    (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

  // 宿主提供的候选工作区（free=布局内各面板 vault，知识库=当前工作区），去重去默认库
  const layoutVaults: string[] = []
  if (supportsWorkspacePicker) {
    for (const path of host.workspaceCwds()) {
      if (normalizeKey(path) !== normalizeKey(defaultVault) && !layoutVaults.some((v) => normalizeKey(v) === normalizeKey(path))) {
        layoutVaults.push(path)
      }
    }
  }

  const vaultName = (path: string): string => path.split(/[/\\]/).filter(Boolean).pop() || path

  const newShellTab = useCallback(
    (shell: TerminalShellId) => {
      close()
      onNewTab({ shell, cwd: currentCwd })
    },
    [close, onNewTab, currentCwd]
  )

  const newAgentTab = useCallback(
    (launcher: (typeof AGENT_LAUNCHERS)[number], cwd: string | null) => {
      close()
      const command = availability[launcher.id] || launcher.candidates[0]
      onNewTab({ cwd, bootCommand: command, label: launcher.label })
    },
    [close, onNewTab, availability]
  )

  const newWorkspaceTab = useCallback(
    (cwd: string | null) => {
      close()
      onNewTab({ cwd })
    },
    [close, onNewTab]
  )

  const pickFolder = useCallback(() => {
    close()
    void window.api.workbench.selectFolder().then((result) => {
      if (result.success && result.data?.path) onNewTab({ cwd: result.data.path })
    })
  }, [close, onNewTab])

  /** 进入工作区开 shell；悬停时右侧展开「在此工作区启动 Agent」二级菜单 */
  const openAgentSubmenu = useCallback(
    (cwd: string, event: React.MouseEvent<HTMLElement>): void => {
      cancelSubmenuCloseTimer()
      const rect = event.currentTarget.getBoundingClientRect()
      setAgentSubmenu({ cwd, rect })
    },
    [cancelSubmenuCloseTimer]
  )

  const workspaceRow = (cwd: string, label: string, icon: string): JSX.Element => (
    <div
      key={cwd}
      role="button"
      tabIndex={0}
      onClick={() => newWorkspaceTab(cwd)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') newWorkspaceTab(cwd)
      }}
      onMouseEnter={(event) => openAgentSubmenu(cwd, event)}
      onMouseLeave={scheduleCloseSubmenu}
      className="group/ws w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg transition-colors text-left cursor-pointer hover:bg-surface-hover"
      title={`${cwd}\n悬停可在此工作区启动 Agent`}
    >
      <AppIcon name={icon} size={15} className="shrink-0 text-accent-orange" />
      <span className="min-w-0 flex-1 truncate text-body font-medium text-fg-primary">{label}</span>
      <AppIcon
        name="chevron_right"
        size={13}
        className={`shrink-0 transition-colors ${
          agentSubmenu?.cwd === cwd ? 'text-fg-disabled' : 'text-fg-subtle group-hover/ws:text-fg-muted'
        }`}
      />
    </div>
  )

  const homeRow = (): JSX.Element => (
    <button
      key="__home__"
      type="button"
      onClick={() => newWorkspaceTab(null)}
      onMouseEnter={() => {
        cancelSubmenuCloseTimer()
        setAgentSubmenu(null)
      }}
      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg transition-colors text-left hover:bg-surface-hover"
    >
      <AppIcon name="folder_open" size={15} className="shrink-0 text-accent-orange" />
      <span className="min-w-0 flex-1 truncate text-body font-medium text-fg-primary">主目录</span>
    </button>
  )

  const agentRow = (
    launcher: (typeof AGENT_LAUNCHERS)[number],
    getCwd: () => string | null
  ): JSX.Element => (
    <button
      key={launcher.id}
      type="button"
      onClick={() => newAgentTab(launcher, getCwd())}
      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg transition-colors text-left hover:bg-surface-hover"
    >
      <AgentBrandIcon agentId={launcher.id} size={15} />
      <span className="min-w-0 flex-1 truncate text-body font-medium text-fg-primary">{launcher.label}</span>
      {availability[launcher.id] === false && (
        <span className="text-[10px] text-fg-muted shrink-0">未安装</span>
      )}
    </button>
  )

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => setOpen((value) => !value)}
        title="新建标签"
        aria-label="新建标签"
        className="w-7 h-7 rounded-md cursor-default flex items-center justify-center text-fg-muted hover:text-fg-primary hover:bg-surface-hover transition-colors shrink-0"
      >
        <AppIcon name="add" size={16} />
      </button>
      {open && (
        <WorkspaceDropdownMenu anchorRef={anchorRef} onClose={close} menuWidth={220}>
          <div
            className="px-2.5 py-1.5 text-caption font-medium text-fg-muted"
            onMouseEnter={() => {
              cancelSubmenuCloseTimer()
              setAgentSubmenu(null)
            }}
          >
            Shell
          </div>
          <div className="px-1 pb-1">
            {SHELL_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => newShellTab(option.id)}
                onMouseEnter={() => {
                  cancelSubmenuCloseTimer()
                  setAgentSubmenu(null)
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg transition-colors text-left hover:bg-surface-hover"
              >
                <AppIcon name="terminal" size={15} className="shrink-0 text-fg-muted" />
                <span className="min-w-0 flex-1 truncate text-body font-medium text-fg-primary">{option.label}</span>
              </button>
            ))}
          </div>
          {supportsWorkspacePicker ? (
            <>
              <div className="border-t border-border-subtle px-2.5 py-1.5 text-caption font-medium text-fg-muted">
                工作区
              </div>
              <div className="px-1 pb-1">
                {defaultVault && workspaceRow(defaultVault, vaultName(defaultVault), 'home')}
                {layoutVaults.map((path) => workspaceRow(path, vaultName(path), 'folder'))}
                {homeRow()}
                <button
                  type="button"
                  onClick={pickFolder}
                  onMouseEnter={() => {
                    cancelSubmenuCloseTimer()
                    setAgentSubmenu(null)
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg transition-colors text-left hover:bg-surface-hover"
                >
                  <AppIcon name="folder_open" size={15} className="shrink-0 text-fg-muted" />
                  <span className="min-w-0 flex-1 truncate text-body font-medium text-fg-primary">选择文件夹…</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="border-t border-border-subtle px-2.5 py-1.5 text-caption font-medium text-fg-muted">
                Agent
              </div>
              <div className="px-1 pb-1">
                {AGENT_LAUNCHERS.map((launcher) =>
                  agentRow(launcher, () => host.preferredVaultPath() ?? currentCwd)
                )}
              </div>
            </>
          )}
        </WorkspaceDropdownMenu>
      )}
      {/* 工作区行的 Agent 二级菜单：portal 到 body（父菜单经 data-workspace-dropdown
          豁免外部点击关闭，不会误关父菜单）；右缘溢出视口时翻转到左侧 */}
      {open && supportsWorkspacePicker && agentSubmenu &&
        createPortal(
          <div
            data-workspace-dropdown="true"
            onMouseEnter={cancelSubmenuCloseTimer}
            onMouseLeave={scheduleCloseSubmenu}
            style={{
              left:
                agentSubmenu.rect.right + 216 > window.innerWidth - 8
                  ? Math.max(8, agentSubmenu.rect.left - 218)
                  : agentSubmenu.rect.right - 2,
              top: Math.max(
                8,
                Math.min(agentSubmenu.rect.top - 6, window.innerHeight - AGENT_LAUNCHERS.length * 32 - 24)
              ),
              width: 216
            }}
            className="fixed z-popover liquid-glass-menu rounded-xl p-1.5 select-none context-menu-animate"
          >
            {AGENT_LAUNCHERS.map((launcher) => agentRow(launcher, () => agentSubmenu.cwd))}
          </div>,
          document.body
        )}
    </>
  )
}

/** 兼容迁移：旧版持久化只有顶层 shell 字段，无 tabs */
function normalizeTabs(pane: FreeTerminalPaneState): { tabs: FreeTerminalTab[]; activeTabId: string } {
  if (Array.isArray(pane.tabs) && pane.tabs.length > 0) {
    const activeTabId = pane.tabs.some((tab) => tab.id === pane.activeTabId) ? pane.activeTabId : pane.tabs[0].id
    return { tabs: pane.tabs, activeTabId }
  }
  const legacyShell = (pane as unknown as { shell?: TerminalShellId | null }).shell ?? null
  const tab: FreeTerminalTab = { id: 'legacy-tab', shell: legacyShell, cwd: null }
  return { tabs: [tab], activeTabId: tab.id }
}

interface TerminalTabsMenuProps {
  tabs: FreeTerminalTab[]
  activeTabId: string
  oscTitles: Record<string, string>
  /** 活动标签滚出可视区时高亮按钮（参照文件面板标签栏） */
  activeHidden: boolean
  onActivate: (tabId: string) => void
  onClose: (tabId: string) => void
}

/** 「全部标签」下拉：标签溢出时的完整列表管理入口（参照文件面板标签栏） */
function TerminalTabsMenu({
  tabs,
  activeTabId,
  oscTitles,
  activeHidden,
  onActivate,
  onClose
}: TerminalTabsMenuProps): JSX.Element {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const close = useCallback(() => setOpen(false), [])

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => setOpen((value) => !value)}
        title="全部标签"
        aria-label="全部标签"
        className={`h-7 px-1 rounded-md cursor-default flex items-center gap-0.5 transition-colors shrink-0 ${
          open || activeHidden
            ? 'text-fg-primary bg-surface-active'
            : 'text-fg-muted hover:text-fg-primary hover:bg-surface-hover'
        }`}
      >
        <AppIcon name="keyboard_arrow_down" size={15} />
        <span className="px-1 min-w-[16px] h-[15px] rounded-full text-tiny leading-[15px] text-center font-semibold bg-surface-hover">
          {tabs.length}
        </span>
      </button>
      {open && (
        <WorkspaceDropdownMenu anchorRef={anchorRef} onClose={close} menuWidth={250} ariaLabel="全部标签">
          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTabId
              const title = resolveTabTitle(tab, oscTitles[tab.id])
              const agentLauncher = agentLauncherForTab(tab)
              const typeText = agentLauncher
                ? `${agentLauncher.label} · ${shellLabel(tab.shell)}`
                : shellLabel(tab.shell)
              return (
                <div
                  key={tab.id}
                  onClick={() => {
                    close()
                    onActivate(tab.id)
                  }}
                  className={`group flex items-center gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer text-label transition-colors ${
                    isActive
                      ? 'bg-primary-fill/10 text-primary font-medium'
                      : 'text-fg-primary hover:bg-surface-hover'
                  }`}
                >
                  {agentLauncher ? (
                    <AgentBrandIcon
                      agentId={agentLauncher.id}
                      size={15}
                      className={`shrink-0 ${isActive ? '' : 'opacity-75'}`}
                    />
                  ) : (
                    <AppIcon
                      name="terminal"
                      size={15}
                      className={`shrink-0 ${isActive ? 'text-primary' : 'text-fg-muted'}`}
                    />
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="truncate">{title}</div>
                    <div className="text-caption text-fg-muted truncate">{typeText}</div>
                  </div>
                  {(tabs.length > 1 || true) && (
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation()
                        onClose(tab.id)
                      }}
                      className="w-5 h-5 rounded-md flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-surface-active text-fg-muted"
                      aria-label="关闭标签"
                    >
                      <AppIcon name="close" size={12} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </WorkspaceDropdownMenu>
      )}
    </>
  )
}

function TerminalPaneContentInner({
  pane,
  canClose,
  onDragPointerDown,
  onHeaderDoubleClick,
  headerLeading,
  headerActions,
  kbCompactHeader = false
}: TerminalPaneContentProps): JSX.Element {
  const host = useTerminalHost()
  const updateTerminalPane = host.updateTerminalPane
  const supportsMaximize = host.supportsMaximize && !kbCompactHeader
  const supportsPaneClose = host.supportsPaneClose && !kbCompactHeader
  // Zen 最大化经宿主钩子读取（共享组件不直连自由 store）；钩子必须无条件调用，
  // 宿主不支持时其实现本身返回 false，按钮另由 supportsMaximize 隐藏。
  const paneMaximized = host.usePaneMaximized(pane.id)
  const isMaximized = supportsMaximize && paneMaximized
  const { tabs, activeTabId } = normalizeTabs(pane)
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0]
  // 标签启动命令内存表：Agent 新标签创建时写入，标签关闭时删除。
  // 不持久化——重启后标签恢复为同位置的普通 shell，不偷偷自动执行命令。
  const bootCommandsRef = useRef(new Map<string, string>())
  // 各标签的运行时标题（OSC 0/2 上报，内存态不持久化）：
  // cmd 的 title 命令、$Host.UI.RawUI.WindowTitle、支持标题上报的 TUI 都会触发。
  const [oscTitles, setOscTitles] = useState<Record<string, string>>({})
  const handleOscTitle = useCallback((tabId: string, title: string | null): void => {
    setOscTitles((prev) => {
      if (title) {
        if (prev[tabId] === title) return prev
        return { ...prev, [tabId]: title }
      }
      if (!(tabId in prev)) return prev
      const next = { ...prev }
      delete next[tabId]
      return next
    })
  }, [])

  const newTab = useCallback(
    (config: { shell?: TerminalShellId | null; cwd?: string | null; bootCommand?: string; label?: string }): void => {
      const tab: FreeTerminalTab = {
        id: nextFreeId('term-tab'),
        shell: config.shell ?? null,
        cwd: config.cwd ?? null,
        ...(config.label ? { label: config.label } : {})
      }
      if (config.bootCommand) bootCommandsRef.current.set(tab.id, config.bootCommand)
      updateTerminalPane(pane.id, { tabs: [...tabs, tab], activeTabId: tab.id })
    },
    [updateTerminalPane, pane.id, tabs]
  )

  const closeTab = useCallback(
    (tabId: string): void => {
      // 最后一个标签关闭即整个会话结束——与 Windows Terminal 同语义，但关闭面板
      // 是不可逆操作，先经宿主确认弹层（free=关闭面板确认；知识库槽位无面板摧毁，
      // 其 requestCloseConfirm 退化为原重置语义，槽位布局不动）。
      if (tabs.length <= 1) {
        if (canClose) host.requestCloseConfirm(pane.id)
        return
      }
      // 非最后标签的关闭守卫（宿主可选钩子）：知识库面板注入实时进程查询，
      // dev server 放在非活跃标签里被关掉不再被静默杀死（确认实现见 KbTerminalPanelContent）。
      // free 宿主不实现守卫恒直通，行为零变化。守卫异步裁决期间 store 层
      // tabs 过滤幂等吸收竞态（关闭已不存在的标签是 no-op）。
      const performClose = (): void => {
        const index = tabs.findIndex((tab) => tab.id === tabId)
        if (index < 0) return
        const nextTabs = tabs.filter((tab) => tab.id !== tabId)
        const nextActive =
          activeTabId === tabId ? nextTabs[Math.min(index, nextTabs.length - 1)].id : activeTabId
        bootCommandsRef.current.delete(tabId)
        releaseTabBootCommand(tabId)
        setOscTitles((prev) => {
          if (!(tabId in prev)) return prev
          const next = { ...prev }
          delete next[tabId]
          return next
        })
        // 标签组件卸载即 kill PTY——无需手动操作会话
        updateTerminalPane(pane.id, { tabs: nextTabs, activeTabId: nextActive })
      }
      if (host.confirmCloseTab) {
        void host.confirmCloseTab(tabId, false).then((proceed) => {
          if (proceed) performClose()
        })
        return
      }
      performClose()
    },
    [tabs, activeTabId, updateTerminalPane, pane.id, canClose, host]
  )

  const activateTab = useCallback(
    (tabId: string): void => {
      if (tabId === activeTabId) return
      updateTerminalPane(pane.id, { activeTabId: tabId })
    },
    [activeTabId, updateTerminalPane, pane.id]
  )

  // ── 标签溢出管理（参照文件面板标签栏）：收缩滚动 + 边缘淡出 + 全部标签下拉 ──
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [scrollEdge, setScrollEdge] = useState<{ canLeft: boolean; canRight: boolean; activeHidden: boolean }>({
    canLeft: false,
    canRight: false,
    activeHidden: false
  })

  const updateScrollState = useCallback((): void => {
    const el = scrollerRef.current
    if (!el) return
    const hasOverflow = el.scrollWidth > el.clientWidth + 2
    const canLeft = hasOverflow && el.scrollLeft > 4
    const canRight = hasOverflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    let activeHidden = false
    if (hasOverflow) {
      const activeEl = el.querySelector<HTMLElement>('[data-term-tab-active="true"]')
      if (activeEl) {
        const scrollerRect = el.getBoundingClientRect()
        const tabRect = activeEl.getBoundingClientRect()
        activeHidden = tabRect.right < scrollerRect.left + 8 || tabRect.left > scrollerRect.right - 8
      }
    }
    setScrollEdge((prev) =>
      prev.canLeft === canLeft && prev.canRight === canRight && prev.activeHidden === activeHidden
        ? prev
        : { canLeft, canRight, activeHidden }
    )
  }, [])

  useEffect(() => {
    const raf = requestAnimationFrame(updateScrollState)
    return () => cancelAnimationFrame(raf)
  }, [tabs, activeTabId, updateScrollState, oscTitles])

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => updateScrollState())
    ro.observe(el)
    return () => ro.disconnect()
  }, [updateScrollState])

  // 激活标签变化时自动滚入可见区；滚轮纵滑映射为横向滚动
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const el = scrollerRef.current
      if (!el) return
      el.querySelector<HTMLElement>('[data-term-tab-active="true"]')
        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' })
      setTimeout(updateScrollState, 180)
    })
    return () => cancelAnimationFrame(raf)
  }, [activeTabId, updateScrollState])

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const handleWheel = (event: WheelEvent): void => {
      if (el.scrollWidth <= el.clientWidth + 1) return
      event.preventDefault()
      el.scrollLeft += Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
      updateScrollState()
    }
    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => el.removeEventListener('wheel', handleWheel)
  }, [updateScrollState])

  const scrollMaskClass =
    scrollEdge.canLeft && scrollEdge.canRight
      ? 'tab-fade-both'
      : scrollEdge.canLeft
        ? 'tab-fade-left'
        : scrollEdge.canRight
          ? 'tab-fade-right'
          : ''

  // Ctrl+T 新建同配置标签 / Ctrl+W 关闭当前标签（Windows Terminal 惯例；macOS 用 Cmd+T/W）：
  // 挂 window 捕获阶段监听：xterm 会吞掉 ctrl 键的冒泡（stopPropagation），
  // 冒泡监听永远收不到——必须在捕获阶段拦截；命中后消费传播，避免 ^T/^W
  // 控制字符泄漏进 shell。仅在焦点位于本面板的 xterm textarea 时生效。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const isMac = window.api.platform === 'darwin'
      const mod = isMac ? event.metaKey : event.ctrlKey
      if (!mod || event.shiftKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (!(target instanceof Element) || !target.classList?.contains('xterm-helper-textarea')) return
      // 宿主无关的归属判定：终端根节点自带 data-terminal-pane 标记，
      // 自由面板与知识库槽位共用同一套快捷键路由。
      const paneRoot = target.closest('[data-terminal-pane]')
      if (!paneRoot || paneRoot.getAttribute('data-terminal-pane') !== pane.id) return
      if (event.key === 't' || event.key === 'T') {
        event.preventDefault()
        event.stopPropagation()
        newTab({ shell: activeTab.shell, cwd: activeTab.cwd })
      } else if (event.key === 'w' || event.key === 'W') {
        event.preventDefault()
        event.stopPropagation()
        closeTab(activeTabId)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [pane.id, newTab, closeTab, activeTab, activeTabId])

  return (
    <div
      className="flex-1 min-h-0 flex flex-col"
      data-terminal-pane={pane.id}
    >
      {/* 标签条即顶栏，跟随应用外观；承载拖拽把手、右键菜单、双击最大化。
          标签溢出时横向收缩滚动 + 边缘淡出，
          「全部标签」下拉提供完整列表管理。「+」紧随末个标签（对齐文件/网页标签栏）。 */}
      <div
        data-pane-menu
        onPointerDown={onDragPointerDown}
        onDoubleClick={(event) => {
          const target = event.target as HTMLElement
          if (target.closest('button, input, textarea, [data-no-pane-drag]')) return
          onHeaderDoubleClick?.()
        }}
        className={`${kbCompactHeader ? 'h-[42px]' : 'h-9'} pl-1.5 pr-1 bg-surface-chrome flex items-stretch gap-1 shrink-0 select-none ${
          onDragPointerDown ? 'cursor-grab active:cursor-grabbing' : ''
        }`}
      >
        {headerLeading && <div className="flex items-center shrink-0 self-center">{headerLeading}</div>}
        {/* 标签滚动区：flex: 0 1 auto 让溢出时自然收缩，未溢出时右侧留白仍属拖拽把手 */}
        <div
          ref={scrollerRef}
          onScroll={updateScrollState}
          onPointerDown={(event) => event.stopPropagation()}
          className={`min-w-0 flex items-end gap-0.5 overflow-x-auto no-scrollbar ${scrollMaskClass}`}
          style={{ flex: '0 1 auto' }}
        >
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId
            const oscTitle = oscTitles[tab.id]
            const title = resolveTabTitle(tab, oscTitle)
            const agentLauncher = agentLauncherForTab(tab)
            const typeText = agentLauncher
              ? `${agentLauncher.label} · ${shellLabel(tab.shell)}`
              : shellLabel(tab.shell)
            // 生效启动位置：显式工作区 > spawn 同款回退（布局内首选工作区）
            const effectiveCwd = tab.cwd ?? host.preferredVaultPath()
            const tooltip = effectiveCwd ? `${typeText}\n${effectiveCwd}` : typeText
            return (
              <div
                key={tab.id}
                data-term-tab-active={isActive ? 'true' : undefined}
                className={`group flex items-center gap-1.5 h-7 pl-2 pr-1 text-caption cursor-default shrink-0 max-w-[150px] ${
                  isActive
                    ? 'bg-surface-solid text-fg-primary rounded-md shadow-sm'
                    : 'text-fg-muted rounded-md hover:bg-surface-hover hover:text-fg-primary'
                }`}
                onClick={() => activateTab(tab.id)}
                onAuxClick={(event) => {
                  if (event.button !== 1) return
                  event.preventDefault()
                  closeTab(tab.id)
                }}
                title={tooltip}
              >
                {agentLauncher && (
                  <AgentBrandIcon
                    agentId={agentLauncher.id}
                    size={13}
                    className={`shrink-0 ${isActive ? '' : 'opacity-70 group-hover:opacity-90'}`}
                  />
                )}
                <span className="truncate">{title}</span>
                {(tabs.length > 1 || canClose) && (
                  <button
                    type="button"
                    onClick={(event) => {
                      event.stopPropagation()
                      closeTab(tab.id)
                    }}
                    className={`w-4 h-4 rounded flex items-center justify-center shrink-0 transition-colors hover:bg-surface-active hover:text-fg-primary ${
                      isActive ? 'text-fg-muted' : 'text-fg-subtle opacity-0 group-hover:opacity-100'
                    }`}
                    aria-label="关闭标签"
                  >
                    <AppIcon name="close" size={11} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
        {/* 「+」紧随末个标签（对齐文件/网页标签栏），点击弹出 Shell 与工作区/Agent 启动菜单；
            容器 items-end 与标签同底缘对齐（h-7 按钮与 h-7 标签同高同心） */}
        <div className="flex items-end shrink-0" data-no-pane-drag>
          <TerminalLaunchMenu onNewTab={newTab} currentCwd={activeTab.cwd} />
        </div>
        {/* 未溢出时的拖拽留白：弹性占位，溢出时自动缩至 0 */}
        <div className="flex-1 min-w-0" />
        <div className="flex items-center gap-0.5 shrink-0" data-no-pane-drag>
          {tabs.length > 1 && (
            <TerminalTabsMenu
              tabs={tabs}
              activeTabId={activeTabId}
              oscTitles={oscTitles}
              activeHidden={scrollEdge.activeHidden}
              onActivate={activateTab}
              onClose={closeTab}
            />
          )}
          {supportsMaximize && (
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => host.toggleMaximize(pane.id)}
              title={isMaximized ? '还原' : '最大化'}
              aria-label={isMaximized ? '还原' : '最大化'}
              className="w-7 h-7 rounded-md cursor-default flex items-center justify-center text-fg-muted hover:text-fg-primary hover:bg-surface-hover transition-colors shrink-0"
            >
              <AppIcon name={isMaximized ? 'compress' : 'center_focus_strong'} size={15} />
            </button>
          )}
          {canClose && supportsPaneClose && (
            <button
              type="button"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => host.requestCloseConfirm(pane.id)}
              title="关闭"
              aria-label="关闭"
              className="w-7 h-7 rounded-md cursor-default flex items-center justify-center text-fg-muted hover:text-on-fill hover:bg-danger-fill transition-colors shrink-0"
            >
              <AppIcon name="close" size={16} />
            </button>
          )}
          {headerActions}
        </div>
      </div>
      {/* xterm 的内容调色板与画布固定为深色；工具栏和菜单继续使用应用主题。 */}
      <div
        className="flex-1 min-h-0 relative"
        data-reader-scope=""
        data-reader-theme="dark"
        data-reader-canvas="dark"
      >
        {tabs.map((tab) => (
          <TerminalTabSession
            key={tab.id}
            paneId={pane.id}
            tab={tab}
            bootCommand={bootCommandsRef.current.get(tab.id) ?? null}
            visible={tab.id === activeTabId}
            onOscTitle={handleOscTitle}
          />
        ))}
      </div>
    </div>
  )
}

const TerminalPaneContent = memo(TerminalPaneContentInner)
export default TerminalPaneContent
