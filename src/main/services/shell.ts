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
 */
export function shellToolModifiers(platform: NodeJS.Platform = process.platform): string[] {
  return [`+${shellToolForPlatform(platform)}`, '+tool_search']
}

/**
 * Fresh execution facts for the model, independent of saved prompts and history.
 * Tells the model which shell syntax to emit (PowerShell vs bash) instead of
 * teaching it how to use a shell — models on Windows otherwise produce POSIX
 * commands that hit native tools and fail. `resolveExecutable` should return
 * the real resolved path from `getPowerShellConfig()` / `getShellConfig()`.
 */
export function shellEnvironmentPrompt(
  cwd: string,
  tools: readonly string[],
  resolveExecutable?: () => string
): string {
  const platform = process.platform
  const os = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : platform
  const shellTool = shellToolForPlatform(platform)
  const executable = tools.includes(shellTool) ? resolveExecutable?.() : undefined
  return (
    `<environment>\nOperating system: ${os} (${platform}).\nWorking directory: ${cwd}.\n` +
    `Path style: ${platform === 'win32' ? 'Windows' : 'POSIX'}.\n` +
    (tools.includes(shellTool)
      ? `Command tool: ${shellTool}.` +
        (executable ? ` Executable: ${executable}.` : '') +
        ` Use command syntax supported by ${executable || shellTool}.\n`
      : 'No command tool is available in this turn.\n') +
    '</environment>'
  )
}
