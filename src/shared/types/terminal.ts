/**
 * 交互式终端（PTY）能力的跨进程契约。
 *
 * 主进程 `services/TerminalService.ts` 基于 node-pty 管理真实伪终端会话，
 * 渲染层经 `terminal:*` IPC 创建/写入/调整尺寸/销毁；输出与退出事件经
 * `terminal:data` / `terminal:exit` 推送。当前暂未接入 UI，能力面先行。
 */

export type TerminalShellId = 'powershell' | 'pwsh' | 'cmd' | 'bash' | 'zsh' | 'sh'

export interface TerminalCreateOptions {
  /** 预设 shell；与 executable 二选一，executable 优先 */
  shell?: TerminalShellId
  /** 自定义 shell 可执行文件路径（绝对路径），如 ssh.exe / wsl.exe / python.exe */
  executable?: string
  /** 追加给 shell 的启动参数；不指定时使用该 shell 的内置默认参数 */
  args?: string[]
  /** 初始工作目录；缺省为用户主目录。目录不存在时回退主目录 */
  cwd?: string
  cols?: number
  rows?: number
  /** 注入子进程的环境变量（合并进当前进程环境） */
  env?: Record<string, string>
}

export interface TerminalSessionInfo {
  id: string
  executable: string
  shell: TerminalShellId | null
  cwd: string
  cols: number
  rows: number
  pid: number
  /** 创建它的渲染进程 webContents id，窗口销毁时会话随之回收 */
  ownerWebContentsId: number
  exited: boolean
  exitCode: number | null
  createdAt: number
}

export interface TerminalDataEvent {
  sessionId: string
  data: string
}

export interface TerminalExitEvent {
  sessionId: string
  exitCode: number
  signal?: number
}

/** 进程树节点（terminal:getProcessTree）：子孙进程的名称/命令行/PID，确认对话框展示用 */
export interface TerminalProcessNode {
  pid: number
  name: string
  commandLine: string
}
