import { bashWrites, powerShellWrites, type ShellWrites } from './agentWriteCoordinator'
import { randomUUID } from 'crypto'
import { homedir } from 'node:os'
import { posix as posixPath, resolve as pathResolve } from 'node:path'
import type Store from 'electron-store'
import { parse as parseShellQuote } from 'shell-quote'
import {
  commandTokens as tokenizeCommand,
  decidePermission,
  MAX_ANALYZABLE_COMMAND_LENGTH,
  parseMode,
  type CommandAnalyzerVerdict,
  type ModeId
} from './permissionPolicy'
import {
  disposePowerShellAstHelper,
  getPowerShellAstHelper,
  type AstParseResult
} from './commandAnalyzer/powershellAstHelper'
import { analyzePowerShellAst } from './commandAnalyzer/psAstAnalyzer'
import {
  analyzeBashCommand,
  parseBashCommandSegments,
  type BashParsedSegment
} from './commandAnalyzer/bashAnalyzer'
import { narrateApproval, type ApprovalNarration } from './approvalNarrator'

/**
 * Browser-use 权限集成钩子（模块级注册，最小侵入）。
 * BrowserUseService 实例化时注册 resolve/record：
 * - resolve：按工具调用参数推导目标域名授权判定（allow/ask/deny + 敏感类目 + 元素语义）；
 * - record：审批结论回写域名授权记忆（allow→会话放行，always→永久放行，deny→会话拒绝）。
 * 未注册时 browser_* 工具退化为普通 BUILTIN_TOOL_EFFECTS 行为（write 类逐次询问）。
 */
export interface BrowserPermissionVerdict {
  domain: string
  sensitiveCategory: string | null
  consequential?: { category: string; matched: string; label: string } | null
  verdict: 'allow' | 'ask' | 'deny'
  reason?: string
  elementLabel?: string
}

export interface BrowserPermissionHooks {
  resolve: (toolName: string, args: Record<string, unknown>) => BrowserPermissionVerdict | null
  record: (toolName: string, args: Record<string, unknown>, decision: 'allow' | 'always' | 'deny') => void
}

let browserPermissionHooks: BrowserPermissionHooks | null = null

export function registerBrowserPermissionHooks(hooks: BrowserPermissionHooks): void {
  browserPermissionHooks = hooks
}

/**
 * Permission modes as accepted at the boundary. Canonical modes are
 * `auto`/`bypass`; legacy values are still accepted everywhere a mode
 * string flows in and mapped to the closest canonical mode by
 * `parseMode` (`default`/`restricted`/`readonly` → `auto`, `full` → `auto`,
 * `readonly` preserved as a non-selectable internal mode).
 */
export type PermissionMode = ModeId | 'default' | 'full' | 'restricted' | 'readonly'

export interface AllowlistEntry {
  id: string
  tool: string
  pattern: string
  createdAt: number
}

export interface ApprovalRequest {
  requestId: string
  sessionId: string
  toolCallId: string
  toolName: string
  args: Record<string, unknown>
  reason: string
  createdAt?: number
  /** 白领可读的人话审批叙事；由主进程规则生成，不含模型输出。 */
  narration?: ApprovalNarration
  /** 模型生成的用户-facing 解释：自动模式下来自 ask 裁决，全放行模式下来自
   *  仅解释调用。与 narration 不同——这是模型输出而非规则事实，渲染层需明确
   *  标注其来源，且不能把它当作审批裁决。 */
  modelExplanation?: string
  /** Worker（子 Agent）归因：审批来自子会话时携带。sessionId 已是父会话 id（路由键），
   *  渲染层据此把审批归入父会话实例并按 workerMeta 渲染"来自 Worker xxx"归因头。 */
  workerId?: string
  workerSessionId?: string
  workerMeta?: { type: string; description: string; parentSessionId: string }
}

export interface ApprovalSettledEvent {
  requestId?: string
  sessionId?: string
  workerId?: string
  reason: 'resolved' | 'timeout' | 'cancelled'
}

/** checkOrRequestApproval 的 Worker 归因参数：装配层在 wireSession 时绑定注入。 */
export interface ApprovalAttribution {
  workerId: string
  workerSessionId: string
  workerMeta: { type: string; description: string; parentSessionId: string }
}

export interface ToolCheckResult {
  allowed: boolean
  needsApproval?: boolean
  reason?: string
  readOnlyCommand?: boolean
  /** 仅用于审批通过后的并发调度，不参与权限决策。 */
  shellWrites?: ShellWrites
  narration?: ApprovalNarration
  /**
   * 人工专属确认：决定性浏览器动作（支付/发布/删除等词表命中）被产品决策为
   * 逐次人工确认，模型审批不得豁免此类动作。仅对 needsApproval=true 有意义。
   */
  humanOnly?: boolean
}

const ALLOWLIST_STORE_KEY = 'agent_permission_allowlist'

// Fallback hard-deny regex patterns used only when AST/segment analysis is
// unavailable (parse failure, truncated AST, >MAX_ANALYZABLE_COMMAND_LENGTH, or non-shell tool)
const HARD_DENY_PATTERNS: RegExp[] = [
  /\brm\s+(?:-[a-z]*f[a-z]*\s+-[a-z]*r[a-z]*|-[a-z]*r[a-z]*\s+-[a-z]*f[a-z]*|--recursive(?:\s+(?:-f|--force))?|(?:-f|--force)\s+--recursive|-(?:r|rf|fr))\s+(?:--no-preserve-root\s+)?(?:\/+(?:\.\.)?(?:\*)?|\/(?:etc|usr|bin|sbin|boot|lib|lib64|System|Library)(?:[\\/]|$|\s)|~[\\/]\*?|\$\{?(?:env:)?(?:HOME|USERPROFILE)\}?[\\/]\*?|[A-Za-z]:[\\/]\*?)/i,
  /\b(?:rd|rmdir)\s+(?:\/s\s+\/q|\/s\/q|\/q\/s)\s+[A-Za-z]:[\\/]\*?/i,
  /\bdel\s+(?:\/s\s+\/q|\/s\/q|\/q\/s)\s+[A-Za-z]:[\\/]\*?/i,
  /\b(?:remove-item|ri)\b[^\r\n]*(?:(?:-rec(?:u(?:r(?:s(?:e)?)?)?)?|-r\b)[^\r\n]*(?:[A-Za-z]:[\\/]\*?(?=[\s;&|]|$)|\/\*|~[\\/]\*?|\$\{?(?:env:)?(?:HOME|USERPROFILE)\}?)|(?:[A-Za-z]:[\\/]\*?(?=[\s;&|]|$)|\/\*|~[\\/]\*?|\$\{?(?:env:)?(?:HOME|USERPROFILE)\}?)[^\r\n]*(?:-rec(?:u(?:r(?:s(?:e)?)?)?)?|-r\b))/i,
  /(?:^|[;&|(\r\n]\s*)format(?:\.(?:com|exe))?(?:\s+(?:\/|-)\S+)*\s+[A-Za-z]:|\b(?:format-volume|mkfs(?:\.[a-z0-9]+)?|wipefs|blkdiscard)\b/i,
  /\bdiskutil\s+(?:eraseDisk|eraseVolume|partitionDisk|zeroDisk|randomDisk|secureErase|apfs\s+deleteContainer)\b/i,
  /\bdd\s+.*of=\/dev\//i,
  /\breg\s+delete\s+(?:hklm|hkey_local_machine)\b/i,
  /\b(?:shutdown|restart-computer|stop-computer|stop-process\s+-name\s+system)\b/i,
  /\b(?:init\s+0|reboot|halt|poweroff)\b/i,
  /\bcrontab\s+(?:[^|\r\n;&]*\s)?-r\b/i,
  /\|\s*(?:(?:sudo|doas|env|xargs|nohup|command|time|nice|timeout(?:\s+\S+)?)\s+(?:[^\r\n|;&]*\s+)?)?(?:iex|invoke-expression|sh|bash|zsh|dash|fish|ksh|ash|powershell|pwsh)\b/i,
  /\b(?:iex|invoke-expression)\s*(?:\(|["'$])/i,
  /\b(?:powershell|pwsh)\b[^\r\n]*\s-(?:e|en|enc|encodedcommand)(?:\b|:)/i,
  /(?:curl|wget)\s+.*\|\s*(?:(?:sudo|doas|env|xargs|nohup|command|time|nice|timeout(?:\s+\S+)?)\s+(?:[^\r\n|;&]*\s+)?)?(?:sh|bash|zsh|dash|fish|ksh|ash|powershell|pwsh|iex|invoke-expression)\b/i,
  /(?:^|[;&|(\r\n]\s*)(?:sh|bash|zsh|dash|fish|ksh|source|\.)\s+(?:<\(\s*(?:curl|wget)\b|-c\s+["']?\$\(\s*(?:curl|wget)\b)/i,
  /\beval\s+["']?\$\(\s*(?:curl|wget)\b/i,
  /(?:\$\{?(?:env:)?(?:WINDIR|SystemRoot)\}?|System32|[\\/]Windows[\\/]System32|[\\/]etc[\\/](?:shadow|gshadow|master\.passwd|passwd|sudoers(?:[\\/]|$))|\.ssh[\\/])/i
]

const DISPLAY_OR_META_COMMANDS = new Set([
  'write-host', 'write-output', 'echo', 'printf',
  'write-warning', 'write-verbose', 'write-debug',
  'get-help', 'get-command', 'gcm'
])
const ALWAYS_HARD_DENIED_COMMANDS = new Set([
  'format-volume', 'shutdown', 'restart-computer', 'stop-computer',
  'reboot', 'halt', 'poweroff', 'iex', 'invoke-expression'
])
const ENCODED_COMMAND_PARAM_RX = /^(?:e|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)$/i
const PS_RECURSE_PARAM_RX = /^(?:r|re|rec|recu|recur|recurs|recurse)$/i
const PS_COMMAND_PARAM_RX = /^(?:c|co|com|comm|comma|comman|command)$/i
const PS_VALUE_FLAGS = new Set([
  'executionpolicy', 'ep', 'workingdirectory', 'wd', 'windowstyle', 'w',
  'outputformat', 'of', 'inputformat', 'if', 'version', 'v',
  'configurationname', 'settingsfile', 'custompipename', 'file', 'f'
])
const PS_FILE_PARAM_RX = /^(?:f|fi|fil|file)$/i
const DRIVE_ROOT_TARGET_RX = /^(?:\/|\/\*|~(?:[\\/]\*?)?|[A-Za-z]:(?:[\\/]\*?)?)$/
const WIN_DRIVE_TARGET_RX = /^[A-Za-z]:(?:[\\/].*)?$/
const HARD_DENY_PATH_TOKEN_RX = /[\\/]etc[\\/](?:shadow|gshadow|master\.passwd|passwd|sudoers(?:[\\/]|$))/i
const ENV_WINDIR_RX = /(?:\$\{?(?:env:)?(?:WINDIR|SystemRoot)\}?|%(?:WINDIR|SystemRoot)%)/i
const DRIVERS_HOSTS_TAIL_RX = /[\\/]System32[\\/]drivers[\\/]etc[\\/]hosts$/i
const PIPED_SHELL_HEADS = new Set([
  'sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'ash', 'csh', 'tcsh', 'powershell', 'pwsh', 'cmd'
])
const SHELL_C_HEADS = new Set(['bash', 'sh', 'zsh', 'dash', 'fish', 'ksh'])
const HOME_VAR_TARGET_RX = /^(?:\$\{?(?:env:)?(?:HOME|USERPROFILE)\}?|%USERPROFILE%)(?:[\\/]\*?)?$/i
const POSIX_SYSTEM_ROOT_TARGETS = new Set([
  '/etc', '/private/etc', '/usr', '/bin', '/sbin', '/boot', '/lib', '/lib64', '/system', '/library'
])

function isRootOrHomeDeleteTarget(raw: string): boolean {
  const cleaned = stripHardDenyQuotes(raw.trim()).replace(/[\\/]\*$/, '')
  if (!cleaned) return false
  if (DRIVE_ROOT_TARGET_RX.test(cleaned) || HOME_VAR_TARGET_RX.test(cleaned)) return true
  if (cleaned.startsWith('/')) {
    const collapsed = cleaned.replace(/^\/+/, '/')
    const resolved = posixPath.resolve('/', collapsed)
    if (resolved === '/') return true
    if (POSIX_SYSTEM_ROOT_TARGETS.has(resolved.toLowerCase())) return true
  }
  try {
    if ((cleaned.startsWith('/') || /^[A-Za-z]:[\\/]/.test(cleaned)) && pathResolve(cleaned) === pathResolve(homedir())) {
      return true
    }
  } catch {
    // ignore invalid path syntax
  }
  return false
}

function isUnresolvedVarToken(raw: string): boolean {
  if (HOME_VAR_TARGET_RX.test(raw) || ENV_WINDIR_RX.test(raw)) return false
  return /\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|%[A-Za-z_][A-Za-z0-9_]*%/.test(raw)
}

function normalizeHardDenyCommandName(raw: string): string {
  return raw.replace(/^.*[\\/]/, '').replace(/\.(?:exe|com|cmd|bat|ps1)$/i, '').toLowerCase()
}

function stripHardDenyQuotes(value: string): string {
  if (value.length >= 2) {
    const a = value[0]
    const b = value[value.length - 1]
    if ((a === '"' && b === '"') || (a === "'" && b === "'")) return value.slice(1, -1)
  }
  return value
}

const SAFE_COMMAND_HEADS = new Set([
  'dir', 'ls', 'cat', 'head', 'tail', 'more', 'less', 'wc',
  'grep', 'find', 'findstr', 'pwd', 'type', 'echo', 'printf',
  'which', 'where', 'whoami', 'hostname', 'uname', 'date', 'test',
  'get-childitem', 'get-content', 'get-item', 'get-location',
  'get-process', 'get-service', 'get-date', 'get-command',
  'compare-object', 'convertto-csv', 'convertto-html', 'convertto-json',
  'format-list', 'format-table', 'group-object',
  'measure-object', 'out-string', 'resolve-path', 'select-object',
  'select-string', 'sort-object', 'split-path', 'test-path',
  'write-output'
])

const SAFE_GIT_SUBCOMMANDS = new Set([
  'status', 'log', 'diff', 'branch', 'show', 'tag', 'rev-parse', 'remote', 'describe'
])

const SAFE_NPM_SUBCOMMANDS = new Set([
  'ls', 'list', 'view', 'outdated', 'explain', 'doctor', 'help', 'prefix', 'root'
])

function matchesWildcard(text: string, pattern: string): boolean {
  if (pattern === '*' || pattern === text) return true
  const normText = text.replace(/\\/g, '/')
  const normPattern = pattern.replace(/\\/g, '/')
  if (normPattern === normText) return true
  const regexStr = '^' + normPattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$'
  return new RegExp(regexStr, 'i').test(normText)
}

export class PermissionEngine {
  private pendingApprovals = new Map<
    string,
    {
      sessionId: string
      toolName: string
      args: Record<string, unknown>
      workerId?: string
      request: ApprovalRequest
      resolve: (allowed: boolean) => void
      reject: (err: Error) => void
      timer: NodeJS.Timeout
    }
  >()
  private requestToolNames = new Map<string, string>()

  constructor(
    private store: Store<Record<string, unknown>>,
    private onApprovalRequest?: (request: ApprovalRequest) => void,
    private resolveShell: () => Promise<{ exe: string; args: string[] }> = async () => {
      throw new Error('resolveShell not injected')
    },
    private extraProtectedRoots: readonly string[] = [],
    private onApprovalSettled?: (event: ApprovalSettledEvent) => void
  ) {}

  public getAllowlist(): AllowlistEntry[] {
    const list = this.store.get(ALLOWLIST_STORE_KEY)
    if (Array.isArray(list)) {
      return list as AllowlistEntry[]
    }
    return []
  }

  public addAllowlistEntry(tool: string, pattern: string): AllowlistEntry {
    const list = this.getAllowlist()
    const entry: AllowlistEntry = {
      id: randomUUID(),
      tool,
      pattern: pattern.trim(),
      createdAt: Date.now()
    }
    list.push(entry)
    this.store.set(ALLOWLIST_STORE_KEY, list)
    return entry
  }

  public removeAllowlistEntry(id: string): void {
    const list = this.getAllowlist().filter((e) => e.id !== id)
    this.store.set(ALLOWLIST_STORE_KEY, list)
  }

  public matchesAllowlist(tool: string, target: string): boolean {
    const list = this.getAllowlist()
    for (const entry of list) {
      if (entry.tool === '*' || entry.tool.toLowerCase() === tool.toLowerCase()) {
        if (matchesWildcard(target, entry.pattern)) {
          return true
        }
      }
    }
    return false
  }

  private matchesUserAllowlist(normTool: string, args: Record<string, unknown>): boolean {
    if (normTool === 'bash' || normTool === 'powershell') {
      const cmd = String(args.command ?? args.cmd ?? args.script ?? '')
      if (!cmd) return false
      return this.matchesAllowlist(normTool, cmd) || this.matchesAllowlist('*', cmd)
    }
    const filePath = String(args.path ?? args.file_path ?? '')
    if (!filePath) return false
    return this.matchesAllowlist(normTool, filePath) || this.matchesAllowlist('*', filePath)
  }

  /**
   * Shell-quote–based segmentation of a command into per-statement token
   * lists. Used to verify that EVERY segment of a compound command stays
   * inside the safe whitelist. Returns `undefined` when the command cannot
   * be safely segmented — unknown ops, PowerShell/bash subexpression
   * syntax (`@(...)`, `$(...)`, backticks) or redirection all fail closed,
   * because a segment we cannot explain is not a segment we can trust.
   */
  public segmentedShellCommands(command: string): string[][] | undefined {
    if (this.isHardDenied(command)) return undefined
    // PowerShell/bash subexpression and command-substitution syntax that
    // shell-quote does NOT surface as an op — a whitelist that cannot see
    // these tokens cannot claim the command is safe. Environment-variable
    // expansions (`$env:`, `${env:}`, `%VAR%`) also fail closed — the
    // resolved path may be sensitive and the segmenter cannot evaluate it.
    if (/@\(|\$\(|`|;\s*\(|=\s*\(|\bInvoke-Expression\b|\biex\b|\$\{?env:|%[A-Za-z_][A-Za-z0-9_]*%/i.test(command)) {
      return undefined
    }
    const tokens = parseShellQuote(command)
    const segments: string[][] = []
    let current: string[] = []
    for (const token of tokens) {
      if (typeof token === 'string') {
        current.push(token)
      } else if (typeof token === 'object' && token !== null && 'op' in token) {
        const op = (token as { op: string }).op
        // Redirection, globs, env assignments and any other op we do not
        // explicitly handle all fail closed — only statement separators
        // are understood.
        if (!['&&', '||', ';', '|', '&'].includes(op)) {
          return undefined
        }
        if (current.length > 0) {
          segments.push(current)
          current = []
        }
      }
    }
    if (current.length > 0) segments.push(current)
    return segments
  }

  public isHardDenied(commandOrPath: string): boolean {
    for (const rx of HARD_DENY_PATTERNS) {
      if (rx.test(commandOrPath)) {
        return true
      }
    }
    return false
  }

  private isHardDeniedPathToken(token: string): boolean {
    if (HARD_DENY_PATH_TOKEN_RX.test(token)) return true
    if (ENV_WINDIR_RX.test(token) && !DRIVERS_HOSTS_TAIL_RX.test(token)) return true
    return false
  }

  private extractPwshInnerCommand(
    args: readonly string[],
    params: readonly { name: string; val?: string | null }[],
    quotedArgs?: readonly string[]
  ): string | null {
    if (
      params.some((p) => PS_FILE_PARAM_RX.test(p.name)) ||
      args.some((a) => a.startsWith('-') && PS_FILE_PARAM_RX.test(a.slice(1).split(':')[0]))
    ) {
      return null
    }
    const joinTokens = (startIdx: number, prefixToken?: string): string | null => {
      const rest = (quotedArgs ?? args).slice(startIdx)
      const all = prefixToken ? [prefixToken, ...rest] : rest
      if (all.length === 0) return null
      // A single unquoted string arg like `"Remove-Item C:\ -Recurse"` is already complete script text;
      // multiple tokens (`Write-Host "a; rm -rf /"`) use `quotedArgs` so string args stay quoted.
      if (all.length === 1) return args[startIdx] ?? prefixToken ?? null
      return all.join(' ')
    }
    const cmdFlagIdx = args.findIndex(
      (a) => a.startsWith('-') && PS_COMMAND_PARAM_RX.test(a.slice(1).split(':')[0])
    )
    if (cmdFlagIdx !== -1) {
      const flag = args[cmdFlagIdx]
      const colonIdx = flag.indexOf(':')
      const inlineVal = colonIdx !== -1 ? flag.slice(colonIdx + 1) || undefined : undefined
      return joinTokens(cmdFlagIdx + 1, inlineVal)
    }
    const cmdParam = params.find((p) => PS_COMMAND_PARAM_RX.test(p.name))
    if (cmdParam?.val) return cmdParam.val

    for (let i = 0; i < args.length; i++) {
      const a = args[i]
      if (a.startsWith('-')) {
        const pname = a.slice(1).split(':')[0].toLowerCase()
        if (!a.includes(':') && PS_VALUE_FLAGS.has(pname)) {
          i++
        }
        continue
      }
      return joinTokens(i)
    }
    return null
  }

  private async isHardDeniedCommandSegment(
    cmdName: string,
    args: readonly string[],
    params: readonly { name: string; val?: string | null }[],
    piped: boolean,
    depth: number,
    resolveShell: () => Promise<{ exe: string; args: string[] }>,
    quotedArgs?: readonly string[]
  ): Promise<boolean> {
    if (ALWAYS_HARD_DENIED_COMMANDS.has(cmdName)) return true
    if (/^mkfs(?:\.[a-z0-9]+)?$/i.test(cmdName)) return true
    if (PIPED_SHELL_HEADS.has(cmdName) && piped) return true
    if (cmdName === 'init' && args.some((a) => a === '0')) return true

    if (cmdName === 'wipefs' || cmdName === 'blkdiscard') return true
    if (cmdName === 'diskutil') {
      const lowerArgs = args.map((a) => a.toLowerCase())
      if (
        lowerArgs.some((a) =>
          ['erasedisk', 'erasevolume', 'partitiondisk', 'zerodisk', 'randomdisk', 'secureerase', 'deletecontainer'].includes(a)
        )
      ) {
        return true
      }
    }
    if (cmdName === 'fdisk') {
      const lowerArgs = args.map((a) => a.toLowerCase())
      if (!lowerArgs.some((a) => a === '-l' || a === '--list' || a === '-v' || a === '--version' || a === '-h' || a === '--help')) {
        return true
      }
    }
    if (cmdName === 'parted') {
      const lowerArgs = args.map((a) => a.toLowerCase())
      const readOnlyParted = lowerArgs.some((a) => a === '-l' || a === '--list' || a === '-v' || a === '--version' || a === 'print')
      const mutatingParted = lowerArgs.some((a) =>
        ['mklabel', 'mktable', 'mkpart', 'rm', 'resizepart', 'rescue', 'move', 'set', 'toggle'].includes(a)
      )
      if (mutatingParted || !readOnlyParted) return true
    }
    if (cmdName === 'crontab' && args.some((a) => /^-[a-z]*r[a-z]*$/i.test(a) || a === '--remove')) {
      return true
    }
    if (cmdName === 'chmod' || cmdName === 'chown' || cmdName === 'chgrp') {
      const hasRecursive = args.some((a) => a === '--recursive' || /^-[a-z]*R[a-z]*$/.test(a))
      if (hasRecursive && args.some((a) => !a.startsWith('-') && isRootOrHomeDeleteTarget(a))) {
        return true
      }
    }

    if (cmdName === 'stop-process' || cmdName === 'kill' || cmdName === 'spps') {
      const hasNameParam = params.some(
        (p) => (p.name === 'name' || p.name === 'n') && p.val?.toLowerCase() === 'system'
      )
      if (hasNameParam) return true
      for (let i = 0; i < args.length; i++) {
        const lower = args[i].toLowerCase()
        if ((lower === '-name' || lower === '-n') && args[i + 1]?.toLowerCase() === 'system') {
          return true
        }
      }
    }

    if (
      cmdName === 'reg' &&
      args.some((a) => a.toLowerCase() === 'delete') &&
      args.some((a) => /^(?:hklm|hkey_local_machine)(?:[\\/]|$)/i.test(a))
    ) {
      return true
    }

    if (cmdName === 'dd' && args.some((a) => /^of=\/dev\//i.test(a))) return true
    if (cmdName === 'format' && args.some((a) => WIN_DRIVE_TARGET_RX.test(a))) return true

    const hasPsRecurse =
      params.some((p) => PS_RECURSE_PARAM_RX.test(p.name)) ||
      args.some((a) => a.startsWith('-') && PS_RECURSE_PARAM_RX.test(a.slice(1).split(':')[0]))

    if (cmdName === 'rm') {
      const hasRecursive =
        hasPsRecurse || args.some((a) => /^-(?:[a-z]*r[a-z]*|-recursive)$/i.test(a))
      if (hasRecursive && args.some((a) => isRootOrHomeDeleteTarget(a))) return true
    }

    if (cmdName === 'rd' || cmdName === 'rmdir' || cmdName === 'del' || cmdName === 'erase') {
      const lowerArgs = args.map((a) => a.toLowerCase())
      const hasSlashS = lowerArgs.some((a) => /^\/(?:s|s\/q|q\/s)$/.test(a))
      const hasSlashQ = lowerArgs.some((a) => /^\/(?:q|s\/q|q\/s)$/.test(a))
      if (
        ((hasSlashS && hasSlashQ) || hasPsRecurse) &&
        args.some((a) => isRootOrHomeDeleteTarget(a))
      ) {
        return true
      }
    }

    if (cmdName === 'remove-item' || cmdName === 'ri') {
      if (hasPsRecurse && args.some((a) => isRootOrHomeDeleteTarget(a))) return true
    }

    if (cmdName === 'powershell' || cmdName === 'pwsh') {
      if (
        params.some((p) => ENCODED_COMMAND_PARAM_RX.test(p.name)) ||
        args.some((a) => a.startsWith('-') && ENCODED_COMMAND_PARAM_RX.test(a.slice(1).split(':')[0]))
      ) {
        return true
      }
      if (depth < 2) {
        const inner = this.extractPwshInnerCommand(args, params, quotedArgs)
        if (inner && (await this.isHardDeniedInnerCommand(inner, 'powershell', depth + 1, resolveShell))) {
          return true
        }
      }
    }

    if (SHELL_C_HEADS.has(cmdName) && depth < 2) {
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '-c' || /^-[a-z]*c[a-z]*$/i.test(args[i])) {
          const inner = args[i + 1]
          if (inner && (await this.isHardDeniedInnerCommand(inner, 'bash', depth + 1, resolveShell))) {
            return true
          }
          break
        }
      }
    }

    if (cmdName === 'cmd' && depth < 2) {
      for (let i = 0; i < args.length; i++) {
        const lower = args[i].toLowerCase()
        if (lower === '/c' || lower === '/k') {
          const inner = args.slice(i + 1).join(' ')
          if (inner && this.isHardDenied(inner)) return true
          break
        }
      }
    }

    if (!DISPLAY_OR_META_COMMANDS.has(cmdName)) {
      for (const a of args) {
        if (this.isHardDeniedPathToken(a)) return true
      }
      for (const p of params) {
        if (p.val && this.isHardDeniedPathToken(p.val)) return true
      }
    }

    return false
  }

  private async isHardDeniedInnerCommand(
    inner: string,
    toolHint: 'powershell' | 'bash',
    depth: number,
    resolveShell: () => Promise<{ exe: string; args: string[] }>
  ): Promise<boolean> {
    if (toolHint === 'bash') {
      const segs = parseBashCommandSegments(inner)
      return segs ? this.isHardDeniedBashSegments(segs, depth, resolveShell) : this.isHardDenied(inner)
    }
    if (inner.trim() && inner.length <= MAX_ANALYZABLE_COMMAND_LENGTH) {
      try {
        const parsed = await getPowerShellAstHelper(resolveShell).analyze(inner)
        if (parsed && parsed.status === 'ok') {
          return this.isHardDeniedPowerShellAst(parsed, depth, resolveShell)
        }
      } catch {
        // fall through to regex fallback
      }
    }
    return this.isHardDenied(inner)
  }

  private async analyzeBashSegmentsSecurity(
    segments: readonly BashParsedSegment[],
    depth: number,
    resolveShell: () => Promise<{ exe: string; args: string[] }>
  ): Promise<{ hardDenied: boolean; bypassReason?: string }> {
    let bypassReason: string | undefined
    for (const seg of segments) {
      if (seg.rceSub) return { hardDenied: true }
      for (const p of [...seg.writeRedirects, ...seg.readRedirects]) {
        if (this.isHardDeniedPathToken(p)) return { hardDenied: true }
      }
      if (seg.tokens.length === 0) continue
      const rawHead = seg.tokens[0]
      if (/^\$\{?[A-Za-z_]/.test(rawHead)) {
        bypassReason ??= '命令包含未解析的动态变量命令头，需要确认。'
      }
      const cmdName = normalizeHardDenyCommandName(rawHead)
      const args = seg.tokens.slice(1)
      if (cmdName === 'sudo' || cmdName === 'doas' || cmdName === 'su') {
        bypassReason ??= '提权命令（sudo/doas/su）在 bypass 模式下也需要确认。'
      }
      if (cmdName === 'rm') {
        const hasRecursive = args.some((a) => /^-(?:[a-z]*r[a-z]*|-recursive)$/i.test(a))
        if (hasRecursive && args.some((a) => !a.startsWith('-') && isUnresolvedVarToken(a))) {
          bypassReason ??= '递归删除命令包含未解析变量目标，在 bypass 模式下也需要确认。'
        }
      }
      if (await this.isHardDeniedCommandSegment(cmdName, args, [], seg.piped, depth, resolveShell)) {
        return { hardDenied: true }
      }
    }
    return { hardDenied: false, bypassReason }
  }

  private async isHardDeniedBashSegments(
    segments: readonly BashParsedSegment[],
    depth: number,
    resolveShell: () => Promise<{ exe: string; args: string[] }>
  ): Promise<boolean> {
    const res = await this.analyzeBashSegmentsSecurity(segments, depth, resolveShell)
    return res.hardDenied
  }

  private async isHardDeniedPowerShellAst(
    parsed: AstParseResult,
    depth: number,
    resolveShell: () => Promise<{ exe: string; args: string[] }>
  ): Promise<boolean> {
    for (const node of parsed.nodes) {
      if (node.type === 'FileRedirectionAst' && node.target) {
        if (this.isHardDeniedPathToken(node.target)) return true
      }
      if (node.type !== 'CommandAst' || !node.cmd) continue
      const cmdName = normalizeHardDenyCommandName(node.cmd)
      const elems = node.elems ?? []
      const params: { name: string; val?: string | null }[] = []
      const args: string[] = []
      const quotedArgs: string[] = []
      const requoteStringArg = (val: string, argType?: string | null): string => {
        if (argType === 'ExpandableStringExpressionAst') return val
        const clean = stripHardDenyQuotes(val)
        if (argType === 'StringConstantExpressionAst' && /[\s;|&'"]/.test(clean)) {
          return `'${clean.replace(/'/g, "''")}'`
        }
        return clean
      }
      for (let i = 1; i < elems.length; i++) {
        const elem = elems[i]
        if (elem.kind === 'param') {
          const pname = (elem.name ?? '').toLowerCase()
          const nextElem = elem.val == null ? elems[i + 1] : undefined
          const resolvedVal =
            elem.val != null
              ? stripHardDenyQuotes(elem.val)
              : nextElem?.kind === 'arg' && nextElem.val != null
                ? stripHardDenyQuotes(nextElem.val)
                : null
          params.push({ name: pname, val: resolvedVal })
          args.push(`-${pname}`)
          quotedArgs.push(`-${pname}`)
          if (elem.val != null) {
            args.push(stripHardDenyQuotes(elem.val))
            quotedArgs.push(requoteStringArg(elem.val, elem.argType))
          }
        } else if (elem.val != null) {
          args.push(stripHardDenyQuotes(elem.val))
          quotedArgs.push(requoteStringArg(elem.val, elem.argType))
        }
      }
      if (
        await this.isHardDeniedCommandSegment(
          cmdName,
          args,
          params,
          node.piped === true,
          depth,
          resolveShell,
          quotedArgs
        )
      ) {
        return true
      }
    }
    return false
  }

  public isSafeShellCommand(command: string): boolean {
    const segments = this.segmentedShellCommands(command)
    if (!segments) return false
    if (segments.length === 0) return true

    for (const seg of segments) {
      if (seg.length === 0) continue
      const rawHead = seg[0].toLowerCase().replace(/^.*[\\/]/, '')
      const head = rawHead.replace(/\.(?:exe|cmd|bat|ps1)$/i, '')

      if (head === 'git') {
        const sub = seg[1]?.toLowerCase()
        if (!sub || !SAFE_GIT_SUBCOMMANDS.has(sub)) return false
      } else if (head === 'npm' || head === 'pnpm' || head === 'yarn') {
        const sub = seg[1]?.toLowerCase()
        if (!sub || !SAFE_NPM_SUBCOMMANDS.has(sub)) return false
      } else if (head === 'node' || head === 'python' || head === 'python3') {
        const flag = seg[1]?.toLowerCase()
        if (flag !== '-v' && flag !== '--version' && flag !== '-h' && flag !== '--help') {
          return false
        }
      } else if (head === 'tsc') {
        const hasNoEmit = seg.some((arg) => arg.toLowerCase() === '--noemit')
        if (!hasNoEmit) return false
      } else if (SAFE_COMMAND_HEADS.has(head)) {
        continue
      } else {
        return false
      }
    }

    return true
  }

  /**
   * Ask the shell-specific analyzer for an AST/segment verdict. Returns
   * `null` when analysis is unavailable (helper down, unparseable, depth
   * exceeded) — the caller fails closed to the regex/whitelist path.
   */
  private async analyzeCommandVerdict(
    normTool: string,
    cmd: string,
    resolveShell: () => Promise<{ exe: string; args: string[] }> = this.resolveShell
  ): Promise<CommandAnalyzerVerdict | null> {
    if (!cmd.trim() || cmd.length > MAX_ANALYZABLE_COMMAND_LENGTH) return null
    try {
      if (normTool === 'powershell') {
        const helper = getPowerShellAstHelper(resolveShell)
        const parsed = await helper.analyze(cmd)
        if (!parsed) return null
        const v = analyzePowerShellAst(parsed)
        return { readOnly: v.readOnly, writeOps: v.writeOps, pathArguments: v.pathArguments, cdTargets: v.cdTargets, commands: v.commands, rejectReason: v.rejectReason }
      }
      if (normTool === 'bash') {
        const v = analyzeBashCommand(cmd)
        return {
          readOnly: v.readOnly,
          writeOps: v.writeOps,
          pathArguments: v.pathArguments,
          writeTargets: v.writeTargets,
          cdTargets: v.cdTargets,
          commands: v.commands,
          rejectReason: v.rejectReason,
          bypassRequiresApproval: v.bypassRequiresApproval,
          bypassReason: v.bypassReason
        }
      }
    } catch {
      return null
    }
    return null
  }

  /**
   * Async policy check — shell commands go through the AST/segment analyzer first;
   * hard-deny inspects parsed commands/redirections when available (so string
   * literals like `Write-Host "format"` or `Write-Host "rm -rf /"` are not
   * falsely blocked) and falls back to regex when analysis is unavailable.
   */
  public async checkToolPermissionAsync(
    mode: PermissionMode,
    toolName: string,
    args: Record<string, unknown>,
    cwd: string,
    resolveShell: () => Promise<{ exe: string; args: string[] }> = this.resolveShell
  ): Promise<ToolCheckResult> {
    const normTool = toolName.toLowerCase()
    const modeId = parseMode(mode)

    const cmd = String(args.command ?? args.cmd ?? args.script ?? '')

    let shellWrites: ShellWrites | undefined
    let analyzerVerdict: CommandAnalyzerVerdict | null = null
    if (cmd.trim() && cmd.length <= MAX_ANALYZABLE_COMMAND_LENGTH && normTool === 'powershell') {
      let parsed: AstParseResult | null = null
      try {
        parsed = await getPowerShellAstHelper(resolveShell).analyze(cmd)
      } catch {
        parsed = null
      }
      if (parsed && parsed.status === 'ok') {
        if (await this.isHardDeniedPowerShellAst(parsed, 0, resolveShell)) {
          return { allowed: false, reason: '命令命中硬性拒绝规则，任何模式都不能放行。' }
        }
      } else if (this.isHardDenied(cmd)) {
        return { allowed: false, reason: '命令命中硬性拒绝规则，任何模式都不能放行。' }
      }
      if (parsed) {
        shellWrites = powerShellWrites(parsed)
        const v = analyzePowerShellAst(parsed)
        analyzerVerdict = {
          readOnly: v.readOnly,
          writeOps: v.writeOps,
          pathArguments: v.pathArguments,
          cdTargets: v.cdTargets,
          commands: v.commands,
          rejectReason: v.rejectReason
        }
      }
    } else if (cmd.trim() && cmd.length <= MAX_ANALYZABLE_COMMAND_LENGTH && normTool === 'bash') {
      const segments = parseBashCommandSegments(cmd)
      let segBypassReason: string | undefined
      if (segments !== null) {
        const sec = await this.analyzeBashSegmentsSecurity(segments, 0, resolveShell)
        if (sec.hardDenied) {
          return { allowed: false, reason: '命令命中硬性拒绝规则，任何模式都不能放行。' }
        }
        segBypassReason = sec.bypassReason
      } else if (this.isHardDenied(cmd)) {
        return { allowed: false, reason: '命令命中硬性拒绝规则，任何模式都不能放行。' }
      } else if (/\b(?:sudo|doas)\b|(?:^|[;&|(\r\n]\s*)su\s+-?(?:c\b|-command\b)/i.test(cmd)) {
        segBypassReason = '提权命令（sudo/doas/su）在 bypass 模式下也需要确认。'
      }
      analyzerVerdict = await this.analyzeCommandVerdict(normTool, cmd, resolveShell)
      if (segments) shellWrites = bashWrites(segments, analyzerVerdict)
      if (analyzerVerdict && segBypassReason && !analyzerVerdict.bypassRequiresApproval) {
        analyzerVerdict = {
          ...analyzerVerdict,
          bypassRequiresApproval: true,
          bypassReason: segBypassReason
        }
      }
    } else {
      // Hard-deny gate runs in EVERY mode including bypass — `rm -rf /`,
      // `format-volume`, `reg delete hklm` are system-level damage that no
      // permission mode should execute. This precedes the user allowlist so
      // an "always allow" entry cannot bless a hard-denied string.
      if (cmd && this.isHardDenied(cmd)) {
        return { allowed: false, reason: '命令命中硬性拒绝规则，任何模式都不能放行。' }
      }
      analyzerVerdict =
        normTool === 'powershell' || normTool === 'bash'
          ? await this.analyzeCommandVerdict(normTool, cmd, resolveShell)
          : null
    }

    let result = decidePermission({
      modeId,
      toolName: normTool,
      args,
      sessionId: '',
      cwd,
      workspaceRoot: cwd,
      interactive: true,
      protectedRoots: this.extraProtectedRoots
    }, analyzerVerdict)

    if (shellWrites) {
      shellWrites.complete = shellWrites.complete && !!analyzerVerdict?.writeOps && !!shellWrites.files.length &&
        !analyzerVerdict.rejectReason && !analyzerVerdict.commands?.some(name => ['mkdir', 'cp', 'mv'].includes(name))
    }
    const readOnlyCommand = analyzerVerdict?.readOnly === true

    // Browser-use 域名授权集成：write 类（click/type/navigate）按 eTLD+1 授权记忆放行；
    // 敏感类目（支付/银行/邮箱/社交发布）强制逐次确认，无视 bypass 与授权记忆；
    // deny 记忆直接拒绝。硬拒绝（readonly/受保护目标）不被授权记忆覆盖。
    let browserVerdict: BrowserPermissionVerdict | null = null
    if (normTool.startsWith('browser_') && browserPermissionHooks) {
      try {
        browserVerdict = browserPermissionHooks.resolve(normTool, args)
      } catch {
        browserVerdict = null
      }
      if (browserVerdict) {
        if (browserVerdict.verdict === 'deny') {
          return {
            allowed: false,
            reason: browserVerdict.reason || `你已拒绝过对 ${browserVerdict.domain} 的浏览器操作。`,
            readOnlyCommand
          }
        }
        const isWriteLike =
          normTool === 'browser_click' || normTool === 'browser_type' || normTool === 'browser_navigate'
        // 授权记忆放行不再区分敏感与否：敏感域名同样纳入记忆（domainGrants 改造），
        // 用户对该域名的批准应完整生效。
        if (
          browserVerdict.verdict === 'allow' &&
          isWriteLike &&
          result.decision !== 'deny'
        ) {
          return { allowed: true, readOnlyCommand }
        }
        // 决定性动作（发布/支付/删除等词表命中）：豁免域名记忆与 bypass 直通，
        // 逐次确认不可豁免——语义精确到元素文本，是安全性与审批疲劳的用户拍板取舍点。
        // bypass 下原本会 allow，必须强制回到 ask。
        if (browserVerdict.consequential && isWriteLike && modeId !== 'readonly') {
          result = {
            ...result,
            decision: 'ask',
            reason: `「${browserVerdict.consequential.matched}」属于${browserVerdict.consequential.label}类不可逆操作，每次都需要你确认。`
          }
        } else if (browserVerdict.sensitiveCategory && isWriteLike && modeId !== 'readonly') {
          // 敏感类目写操作：改写审批文案保留敏感性提示，但不再强制逐次确认——
          // 授权记忆对敏感域名同样生效（点「允许」会话内不再打扰，「总是允许」永久放行，
          // bypass 模式直接放行），避免知乎/微博等常用站点每次点击都弹审批。
          result = {
            ...result,
            reason: `目标属于${browserVerdict.sensitiveCategory}类敏感站点（${browserVerdict.domain}），首次操作需要确认。`
          }
        }
      }
    }

    // User allowlist may promote an `ask` (except protected or sensitive targets),
    // never override a hard/readonly `deny`.
    if (
      result.decision === 'ask' &&
      !result.paths.some((path) => path.boundary === 'protected' || path.sensitive) &&
      this.matchesUserAllowlist(normTool, args)
    ) {
      return { allowed: true, readOnlyCommand, shellWrites }
    }

    // Structural second opinion: bash-only fallback when the analyzer was
    // unavailable (`null`). PowerShell never falls back to `shell-quote`
    // because POSIX tokenization cannot inspect PowerShell scriptblocks.
    if (
      modeId === 'auto' &&
      result.decision === 'ask' &&
      normTool === 'bash' &&
      !result.paths.some((path) => path.sensitive || path.boundary === 'protected') &&
      analyzerVerdict === null
    ) {
      if (cmd && this.isSafeShellCommand(cmd)) {
        result = { ...result, decision: 'allow', reason: '复合命令逐段通过白名单检查。' }
      }
    }

    if (result.decision === 'allow') {
      return { allowed: true, readOnlyCommand, shellWrites }
    }
    if (result.decision === 'deny') {
      return { allowed: false, reason: result.reason, readOnlyCommand }
    }
    let narration: ApprovalNarration | undefined
    // 决定性浏览器动作（发布/支付/删除等词表命中）是产品层面的逐次人工确认
    // 决策，不走模型审批豁免。
    const humanOnly = Boolean(
      browserVerdict?.consequential &&
        (normTool === 'browser_click' || normTool === 'browser_type' || normTool === 'browser_navigate')
    )
    try {
      const shellTokens = result.command?.normalized ? tokenizeCommand(result.command.normalized) : []
      const browserReasonCode =
        browserVerdict &&
        (normTool === 'browser_click' || normTool === 'browser_type' || normTool === 'browser_navigate')
          ? browserVerdict.consequential
            ? ('browser-consequential' as const)
            : browserVerdict.sensitiveCategory
            ? ('browser-write-sensitive' as const)
            : normTool === 'browser_navigate'
              ? ('browser-navigate' as const)
              : ('browser-write' as const)
          : undefined
      narration = narrateApproval({
        reasonCode: browserReasonCode ?? result.reasonCode,
        toolName: normTool,
        paths: result.paths,
        executable: result.command?.executable,
        commandArgs: shellTokens.slice(1),
        cwd,
        ...(browserVerdict
          ? {
              browser: {
                domain: browserVerdict.domain,
                sensitiveCategory: browserVerdict.sensitiveCategory,
                consequential: browserVerdict.consequential ?? undefined,
                elementLabel: browserVerdict.elementLabel,
                toolName: normTool
              }
            }
          : {})
      })
    } catch {
      narration = undefined
    }
    return {
      allowed: false,
      needsApproval: true,
      reason: result.reason,
      readOnlyCommand,
      shellWrites,
      narration,
      humanOnly
    }
  }

  public async checkOrRequestApproval(params: {
    sessionId: string
    mode: PermissionMode
    toolCallId: string
    toolName: string
    args: Record<string, unknown>
    cwd: string
    attribution?: ApprovalAttribution
  }): Promise<{ allowed: boolean; reason?: string; readOnlyCommand?: boolean }> {
    const { sessionId, mode, toolCallId, toolName, args, cwd, attribution } = params
    const check = await this.checkToolPermissionAsync(mode, toolName, args, cwd, this.resolveShell)

    if (check.allowed) {
      return { allowed: true, readOnlyCommand: check.readOnlyCommand }
    }

    if (!check.needsApproval) {
      return { allowed: false, reason: check.reason, readOnlyCommand: check.readOnlyCommand }
    }

    return this.requestHumanApproval({ sessionId, toolCallId, toolName, args, check, attribution })
  }

  /**
   * 发起人工审批弹窗并等待裁决（10 分钟超时即拒绝）。
   * 与 checkToolPermissionAsync 分离暴露，供装配层在规则判定之后、人工确认之前
   * 插入其他审批路径（如模型审批）：模型不可判/出错/超时时回落到这里，
   * 行为与插入前完全一致。
   */
  public requestHumanApproval(params: {
    sessionId: string
    toolCallId: string
    toolName: string
    args: Record<string, unknown>
    check: ToolCheckResult
    attribution?: ApprovalAttribution
    /** 模型已生成的影响解释（auto 的 ask 裁决或全放行解释调用）。 */
    modelExplanation?: string
    /** 仅解释不裁决的异步补充；卡片先出现，结果只回填仍挂起的请求。 */
    explain?: () => Promise<string | null | undefined>
  }): Promise<{ allowed: boolean; reason?: string; readOnlyCommand?: boolean }> {
    const { sessionId, toolCallId, toolName, args, check, attribution, modelExplanation, explain } = params
    const requestId = randomUUID()
    const request: ApprovalRequest = {
      requestId,
      sessionId,
      toolCallId,
      toolName,
      args,
      reason: check.reason || `Tool execution requires confirmation: ${toolName}`,
      createdAt: Date.now(),
      narration: check.narration,
      ...(modelExplanation ? { modelExplanation } : {}),
      ...(attribution
        ? {
            workerId: attribution.workerId,
            workerSessionId: attribution.workerSessionId,
            workerMeta: { ...attribution.workerMeta }
          }
        : {})
    }

    return new Promise<{ allowed: boolean; reason?: string; readOnlyCommand?: boolean }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingApprovals.delete(requestId)
        this.requestToolNames.delete(requestId)
        this.onApprovalSettled?.({
          requestId,
          sessionId,
          workerId: attribution?.workerId,
          reason: 'timeout'
        })
        resolve({ allowed: false, reason: 'Approval request timed out after 10 minutes', readOnlyCommand: check.readOnlyCommand })
      }, 10 * 60 * 1000)

      this.requestToolNames.set(requestId, toolName.toLowerCase())
      this.pendingApprovals.set(requestId, {
        sessionId,
        toolName: toolName.toLowerCase(),
        args,
        ...(attribution ? { workerId: attribution.workerId } : {}),
        request,
        resolve: (allowed: boolean) => {
          clearTimeout(timer)
          this.requestToolNames.delete(requestId)
          resolve(
            allowed
              ? { allowed: true, readOnlyCommand: check.readOnlyCommand }
              : { allowed: false, reason: 'Action denied by user', readOnlyCommand: check.readOnlyCommand }
          )
        },
        reject: (err: Error) => {
          clearTimeout(timer)
          this.requestToolNames.delete(requestId)
          reject(err)
        },
        timer
      })

      if (this.onApprovalRequest) {
        this.onApprovalRequest(request)
      }
      if (explain && this.onApprovalRequest) {
        void this.attachApprovalExplanation(requestId, explain)
      }
    })
  }

  /** 解释是审批卡的可选增强：请求已结束或解释为空时丢弃，绝不改变放行结果。 */
  private async attachApprovalExplanation(
    requestId: string,
    explain: () => Promise<string | null | undefined>
  ): Promise<void> {
    if (!this.pendingApprovals.has(requestId)) return
    try {
      const explanation = (await explain())?.trim()
      if (!explanation) return
      const pending = this.pendingApprovals.get(requestId)
      if (!pending) return
      pending.request = { ...pending.request, modelExplanation: explanation }
      this.onApprovalRequest?.(pending.request)
    } catch {
      // 解释失败不影响人工审批，卡片保留原有规则说明与命令详情。
    }
  }

  public resolveApproval(
    requestId: string,
    decision: 'allow' | 'always' | 'deny',
    pattern?: string
  ): boolean {
    const pending = this.pendingApprovals.get(requestId)
    if (!pending) {
      return false
    }

    this.pendingApprovals.delete(requestId)
    clearTimeout(pending.timer)

    // browser-use 域名授权记忆：审批结论经 hooks 回写（allow→会话放行、
    // always→永久放行、deny→会话拒绝）；敏感类目在 record 内部不落记忆。
    // browser 工具不走 allowlist（按路径/命令匹配的模型对 URL 参数无意义）。
    if (pending.toolName.startsWith('browser_') && browserPermissionHooks) {
      try {
        browserPermissionHooks.record(pending.toolName, pending.args, decision)
      } catch {
        /* 授权记忆失败不影响本次审批结论 */
      }
    }

    if (decision === 'always') {
      if (pattern && pattern.trim() && !pending.toolName.startsWith('browser_')) {
        // Scope the remembered permission to the tool that was approved —
        // a wildcard-tool entry would let one approval on `powershell`
        // silently bless the same target under `bash` or any future tool.
        this.addAllowlistEntry(this.requestToolNames.get(requestId) ?? '*', pattern.trim())
      }
      pending.resolve(true)
      this.requestToolNames.delete(requestId)
      this.onApprovalSettled?.({
        requestId,
        sessionId: pending.sessionId,
        workerId: pending.workerId,
        reason: 'resolved'
      })
      return true
    }

    if (decision === 'allow') {
      pending.resolve(true)
      this.requestToolNames.delete(requestId)
      this.onApprovalSettled?.({
        requestId,
        sessionId: pending.sessionId,
        workerId: pending.workerId,
        reason: 'resolved'
      })
      return true
    }

    pending.resolve(false)
    this.requestToolNames.delete(requestId)
    this.onApprovalSettled?.({
      requestId,
      sessionId: pending.sessionId,
      workerId: pending.workerId,
      reason: 'resolved'
    })
    return true
  }

  public getPendingApprovals(sessionId?: string): ApprovalRequest[] {
    const list: ApprovalRequest[] = []
    for (const item of this.pendingApprovals.values()) {
      if (sessionId && item.sessionId !== sessionId) continue
      list.push({ ...item.request })
    }
    return list.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  }

  public getPendingApprovalCount(sessionId: string): number {
    let count = 0
    for (const item of this.pendingApprovals.values()) {
      if (item.sessionId === sessionId) count += 1
    }
    return count
  }

  public cancelPendingApprovalsForSession(sessionId: string): void {
    let cancelled = false
    for (const [id, item] of this.pendingApprovals.entries()) {
      if (item.sessionId === sessionId) {
        clearTimeout(item.timer)
        item.resolve(false)
        this.pendingApprovals.delete(id)
        this.requestToolNames.delete(id)
        cancelled = true
      }
    }
    if (cancelled) {
      this.onApprovalSettled?.({ sessionId, reason: 'cancelled' })
    }
  }

  /** 按 Worker 归因维度清理悬挂审批（worker abort/销毁级联时调用）。
   *  sessionId 维度匹配不到——审批按父会话 id 挂载路由，workerId 才是归因键。 */
  public cancelPendingApprovalsForWorker(workerId: string): void {
    let cancelled = false
    for (const [id, item] of this.pendingApprovals.entries()) {
      if (item.workerId === workerId) {
        clearTimeout(item.timer)
        item.resolve(false)
        this.pendingApprovals.delete(id)
        this.requestToolNames.delete(id)
        cancelled = true
      }
    }
    if (cancelled) {
      this.onApprovalSettled?.({ workerId, reason: 'cancelled' })
    }
  }

  public dispose(): void {
    disposePowerShellAstHelper()
  }
}
