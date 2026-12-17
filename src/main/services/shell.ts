export type ShellToolName = 'powershell' | 'bash'

export function shellToolForPlatform(platform: NodeJS.Platform = process.platform): ShellToolName {
  return platform === 'win32' ? 'powershell' : 'bash'
}

export function excludedShellTools(platform: NodeJS.Platform = process.platform): ShellToolName[] {
  return [shellToolForPlatform(platform) === 'powershell' ? 'bash' : 'powershell']
}

/**
 * `tools` modifiers passed to `createAgentSession` so the platform shell tool is
 * activated on top of pi's default set (read/bash/edit/write). The pi default
 * list never includes `powershell`, so on Windows it must be added explicitly;
 * the other shell tool is removed via `excludeTools`.
 *
 * `+tool_search` 同理：pi 的 tool-search 扩展注册时 defaultActive=false，
 * 必须显式激活才可用。它是 deferred 工具（browser_* 等）的唯一发现入口，
 * 目录提示见 extensions/deferredToolsCatalog.ts。
 *
 * `+ls/+find/+grep`：与 Worker 会话的工具面保持一致（subagentTypes 的
 * BASE_READONLY_TOOLS 已包含三者，scout 角色提示词更明确要求"先用 ls/find/grep
 * 摸清目录结构"）。主会话缺失这三者会让模型在两套工具语义间摇摆，并诱发它编造
 * 不存在的工具名（实测出现过调用 `glob`）。三者的二进制由 prepare-runtime 随包
 * 分发、agentRuntimeEnv 前置进 PATH，见各自模块注释。
 */
export function shellToolModifiers(platform: NodeJS.Platform = process.platform): string[] {
  return [`+${shellToolForPlatform(platform)}`, '+tool_search', '+ls', '+find', '+grep']
}

/**
 * High-frequency cross-shell syntax facts injected into `<environment>` only
 * when the platform shell tool is active (never a full shell tutorial).
 */
function shellSyntaxHint(platform: NodeJS.Platform, executable?: string): string {
  if (platform === 'win32') {
    const base = executable?.split(/[\\/]/).pop()?.toLowerCase()
    const globNote = 'PowerShell does not expand globs for native executables (e.g. pass a dir + -g "*.md" to rg, not path/*.md)'
    return base === 'powershell.exe'
      ? `${globNote}; Windows PowerShell 5.1 does not support && or ||.`
      : `${globNote}.`
  }
  if (platform === 'darwin') {
    return !executable || executable === '/bin/bash'
      ? "macOS /bin/bash is Bash 3.2 with BSD userland (no Bash 4+ syntax or GNU-only flags like sed -i without '' / grep -P)."
      : "macOS ships BSD userland (avoid GNU-only flags like sed -i without '' or grep -P)."
  }
  return ''
}

/**
 * Fresh execution facts for the model, independent of saved prompts and history.
 * Tells the model which shell syntax to emit (PowerShell vs bash) and flags
 * high-frequency cross-shell traps (without turning into a shell tutorial).
 * `resolveExecutable` should return the real resolved path from
 * `getPowerShellConfig()` / `getShellConfig()`.
 */
export function shellEnvironmentPrompt(
  cwd: string,
  tools: readonly string[],
  resolveExecutable?: () => string,
  platform: NodeJS.Platform = process.platform
): string {
  const os = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : platform
  const shellTool = shellToolForPlatform(platform)
  const hasShell = tools.includes(shellTool)
  const executable = hasShell ? resolveExecutable?.() : undefined
  const hint = hasShell ? shellSyntaxHint(platform, executable) : ''
  return (
    `<environment>\nOperating system: ${os} (${platform}).\nWorking directory: ${cwd}.\n` +
    `Path style: ${platform === 'win32' ? 'Windows' : 'POSIX'}.\n` +
    (hasShell
      ? `Command tool: ${shellTool}.` +
        (executable ? ` Executable: ${executable}.` : '') +
        ` Use command syntax supported by ${executable || shellTool}.\n` +
        (hint ? `${hint}\n` : '')
      : 'No command tool is available in this turn.\n') +
    '</environment>'
  )
}
