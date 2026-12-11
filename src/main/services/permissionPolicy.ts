/**
 * Permission decision kernel — ported from mu-agent's permissions.ts and
 * modes.ts (pi 0.85.0) and adapted to this app's pi 1.6.0 `beforeToolCall`
 * wiring and electron-store persistence.
 *
 * Pure policy calculation: decides allow / ask / deny from a tool call's
 * name, args, cwd and the active mode. It never opens UI and never executes
 * a command — the caller (PermissionEngine) turns an `ask` into the
 * renderer's approval card.
 */
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, relative, resolve } from 'node:path'
import { gateExternalCommand, looksLikeInspectablePath } from './commandAnalyzer/externalCommandGate'


export const MODE_IDS = ['auto', 'bypass'] as const
export type ModeId = (typeof MODE_IDS)[number]

/**
 * Modes the policy understands beyond the canonical two. `readonly` is a
 * legacy alias preserved for inbound mode strings: it disables every
 * mutating tool and shell command outright. It is not user-selectable.
 */
export type ExtendedModeId = ModeId | 'readonly'

export interface ModeDefinition {
  id: ModeId
  aliases: readonly string[]
  description: string
}

export const MODE_DEFINITIONS: readonly ModeDefinition[] = [
  {
    id: 'auto',
    aliases: ['acceptEdits', 'build', 'full', 'ask', 'restricted', 'default'],
    description: '自动执行工作区内编辑和一般命令；工作区外修改及高风险操作需要确认。'
  },
  {
    id: 'bypass',
    aliases: ['yolo'],
    description: '跳过一般操作确认；读取密钥、提权、自启动项仍需确认，系统破坏操作直接拦截（无 OS 级沙箱隔离）。'
  }
]

const MODE_LOOKUP = new Map<string, ModeId>(
  MODE_DEFINITIONS.flatMap((mode) => [
    [mode.id.toLowerCase(), mode.id] as const,
    ...mode.aliases.map((alias) => [alias.toLowerCase(), mode.id] as const)
  ])
)

export function parseMode(value: string | undefined | null): ExtendedModeId {
  const normalized = (value ?? 'auto').trim().toLowerCase()
  if (!normalized) return 'auto'
  if (normalized === 'readonly') return 'readonly'
  const mode = MODE_LOOKUP.get(normalized)
  if (mode) return mode
  return 'auto'
}


export type ToolEffectKind =
  | 'read'
  | 'write'
  | 'delete'
  | 'execute'
  | 'network-read'
  | 'network-write'
  | 'credential'
  | 'control'
  | 'unknown'

export type ToolPathScope = 'workspace' | 'arbitrary' | 'declared' | 'none'

export interface ToolEffect {
  kind: ToolEffectKind
  kinds?: ToolEffectKind[]
  paths?: ToolPathScope
  reversible?: boolean
  description: string
}

export const EFFECT_RANK: Readonly<Record<ToolEffectKind, number>> = {
  control: 0,
  read: 1,
  'network-read': 2,
  write: 3,
  execute: 4,
  'network-write': 5,
  delete: 6,
  credential: 7,
  unknown: 8
}

const UNKNOWN_EFFECT: ToolEffect = {
  kind: 'unknown',
  paths: 'arbitrary',
  reversible: false,
  description: '未登记副作用，无法确认工具安全边界。'
}

const BUILTIN_TOOL_EFFECTS: Readonly<Record<string, ToolEffect>> = {
  read: { kind: 'read', paths: 'declared', reversible: true, description: '读取文件内容。' },
  grep: { kind: 'read', paths: 'declared', reversible: true, description: '搜索文件内容。' },
  find: { kind: 'read', paths: 'declared', reversible: true, description: '查找文件路径。' },
  ls: { kind: 'read', paths: 'declared', reversible: true, description: '列出目录内容。' },
  write: { kind: 'write', paths: 'declared', reversible: false, description: '创建或覆盖文件。' },
  edit: { kind: 'write', paths: 'declared', reversible: true, description: '精确修改文件。' },
  write_memory: {
    kind: 'write',
    paths: 'declared',
    reversible: true,
    description: '写入持久记忆文件（MEMORY.md / .multideck/memory/ / 项目 AGENTS.md 索引区 / 全局 AGENTS.md 规则小节）。'
  }
  ,
  bash: { kind: 'execute', paths: 'arbitrary', reversible: false, description: '执行 Bash 命令或进程。' },
  powershell: { kind: 'execute', paths: 'arbitrary', reversible: false, description: '执行 PowerShell 命令或进程。' }
  ,
  web_search: { kind: 'read', paths: 'none', reversible: true, description: '通过已登录平台联网搜索，无本地副作用。' }
  ,
  web_fetch: { kind: 'read', paths: 'none', reversible: true, description: '匿名 GET 抓取网页正文（不带登录态 Cookie），提取为 Markdown；内部私网地址被结构性阻断。' }
  ,
  image_gen: { kind: 'read', paths: 'none', reversible: true, description: '通过已登录平台调用 AI 生图，产物落盘到会话工作区的 .multideck/image/。' }
  ,
  webai_platforms: { kind: 'read', paths: 'none', reversible: true, description: '列出 MultiDeck 已适配的 Web AI 平台及登录状态，无页面副作用。' }
  ,
  webai_list_panes: { kind: 'read', paths: 'none', reversible: true, description: '列出当前工作台已打开的前台 Web AI 面板，无页面副作用。' }
  ,
  webai_read: { kind: 'read', paths: 'none', reversible: true, description: '读取前台 Web AI 面板最新回复内容，无写入副作用。' }
  ,
  webai_open: { kind: 'control', paths: 'none', reversible: true, description: '在当前工作台打开或切换指定平台的前台 Web AI 面板。' }
  ,
  webai_ask: { kind: 'read', paths: 'none', reversible: true, description: '通过后台已登录 Web AI 平台发起问答或深度研究并采集完整回复，不修改本地工作区。' }
  ,
  browser_tabs: { kind: 'read', paths: 'none', reversible: true, description: '列出已注册的浏览器面板，无页面副作用。' }
  ,
  browser_snapshot: { kind: 'read', paths: 'none', reversible: true, description: '读取浏览器面板页面结构，无写入副作用。' }
  ,
  browser_read_pdf: { kind: 'read', paths: 'none', reversible: true, description: '从浏览器面板读取 PDF 文本（同 Session 取字节并在内存解析），无写入副作用。' }
  ,
  browser_screenshot: { kind: 'read', paths: 'none', reversible: true, description: '对浏览器面板视口截图并落盘应用数据目录。' }
  ,
  browser_scroll: { kind: 'read', paths: 'none', reversible: true, description: '滚动浏览器面板页面视口，不修改页面状态。' }
  ,
  browser_wait_for: {
    kind: 'read',
    paths: 'none',
    reversible: true,
    description: '等待页面满足指定文本条件、内容稳定或经过固定时长，无页面写入副作用。'
  }
  ,
  browser_click: { kind: 'write', paths: 'none', reversible: false, description: '以用户登录态点击页面元素，可能触发提交、发布、支付等不可逆操作。' }
  ,
  browser_type: { kind: 'write', paths: 'none', reversible: false, description: '以用户登录态向页面输入文本，内容可能进入表单或消息。' }
  ,
  browser_navigate: { kind: 'write', paths: 'none', reversible: true, description: '在浏览器面板打开 URL；GET 型导航可能触发服务端副作用，且是后续写入动作的前提。' }
  ,
  tool_search: { kind: 'control', paths: 'none', reversible: true, description: '搜索并激活未加载的 deferred 工具（如 browser_* 组），只改变本会话的工具声明集，不直接产生副作用。' }
  ,
  subagent: { kind: 'control', paths: 'none', reversible: true, description: '派发子代理执行任务；子代理产生的文件/命令副作用由其会话内的工具调用独立审批承担。' }
  ,
  worker_result: { kind: 'read', paths: 'none', reversible: true, description: '查询子代理运行状态与结果，无本地副作用。' }
  ,
  worker_steer: { kind: 'control', paths: 'none', reversible: true, description: '向运行中的子代理注入转向消息，改变其后续行为但不直接产生本地副作用。' }
  ,
  list_models: { kind: 'read', paths: 'none', reversible: true, description: '查询可用于子代理派发的模型清单，无本地副作用。' }
  ,
  notify_parent: { kind: 'read', paths: 'none', reversible: true, description: '子代理向父会话发送单向通报，无本地副作用。' }
  ,
  ask_parent: { kind: 'read', paths: 'none', reversible: true, description: '子代理向父会话记录提问并暂停，无本地副作用。' }
}

function effectKinds(effect: ToolEffect): ToolEffectKind[] {
  return [...new Set([effect.kind, ...(effect.kinds ?? [])])]
}

function highestRiskEffect(effect: ToolEffect): ToolEffectKind {
  return effectKinds(effect).sort((a, b) => EFFECT_RANK[b] - EFFECT_RANK[a])[0] ?? 'unknown'
}

function getToolEffect(toolName: string): ToolEffect {
  return BUILTIN_TOOL_EFFECTS[toolName] ?? UNKNOWN_EFFECT
}

// MCP 工具按 destructive、信任状态与只读注解分层；注解和信任状态在运行时
// 经宿主注册的解析器查询，不写入静态 effect 表。

export interface McpToolPermissionInfo {
  /** 服务器声明 readOnlyHint === true（未声明视为非只读）。 */
  readOnly: boolean
  /** 服务器声明 destructiveHint === true。 */
  destructive: boolean
  /** 用户在设置 UI 标记的服务器级信任。 */
  trusted: boolean
}

export interface McpToolResolution {
  server: string
  tool: string
  info: McpToolPermissionInfo
}

export type McpToolResolver = (server: string, tool: string) => McpToolPermissionInfo | null

let mcpToolResolver: McpToolResolver | null = null

/** 宿主（AgentSessionService）启动时注入；null 表示 MCP 权限分层未启用。 */
export function registerMcpToolResolver(resolver: McpToolResolver | null): void {
  mcpToolResolver = resolver
}

/** 解析 mcp__<server>__<tool> 工具名；非 MCP 工具返回 null。 */
export function parseMcpToolName(toolName: string): { server: string; tool: string } | null {
  const normalized = toolName.toLowerCase()
  if (!normalized.startsWith('mcp__')) return null
  const rest = normalized.slice('mcp__'.length)
  // 服务器名禁止双下划线，因此按最后一个 __ 切分。
  const sep = rest.lastIndexOf('__')
  if (sep <= 0) return null
  return { server: rest.slice(0, sep), tool: rest.slice(sep + 2) }
}

/** MCP 资源工具（内核 resources.ts）：读操作，跨服务器，无 mcp__ 前缀。 */
export const MCP_RESOURCE_TOOL_NAMES = new Set([
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'read_mcp_resource'
])


export interface PermissionContext {
  modeId: ExtendedModeId
  toolName: string
  args: unknown
  sessionId: string
  cwd: string
  workspaceRoot: string
  interactive: boolean
  allowedReadRoots?: readonly string[]
  protectedRoots?: readonly string[]
}

export type PathBoundary = 'workspace' | 'allowed-read-root' | 'outside' | 'protected' | 'invalid'

/**
 * File/directory names and suffixes whose contents are treated as credentials.
 * A read hitting any of these is upgraded to the `credential` risk tier and
 * requires user confirmation in every mode — the file itself may be anywhere,
 * what matters is that its contents would be sent to a remote model platform.
 * Aligned with Claude Code's sensitive-file gating (.env, private keys, etc).
 */
const SENSITIVE_FILE_BASENAMES = new Set([
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'known_hosts', 'authorized_keys',
  'credentials', 'config.json.credentials', 'netrc', '.netrc', 'htpasswd', '.htpasswd',
  'shadow', 'passwd', 'pgpass', '.pgpass', 'my.cnf', 'kubeconfig',
  'git-credentials', 'npmrc', 'yarnrc', 'pypirc'
])

const SENSITIVE_FILE_SUFFIXES = [
  '.pem', '.key', '.pfx', '.p12', '.keystore', '.jks', '.kdbx', '.asc', '.gpg',
  '.ppk', '.ovpn', '.mobileconfig'
]

const SENSITIVE_DIR_NAMES = new Set([
  '.ssh', '.aws', '.gnupg', '.gpg', '.azure', '.kube', '.docker', '.config\\gcloud', '.config\\gh'
])

export function isSensitiveFilePath(normalizedPath: string, input: string): boolean {
  // Windows silently strips trailing dots/spaces, and NTFS ADS hides the
  // real file behind a colon (`x.txt:.env`). Normalize both before matching.
  const names = new Set<string>()
  for (const rawCandidate of [normalizedPath, input]) {
    if (!rawCandidate) continue
    const candidate = rawCandidate.replace(/^["']|["']$/g, '')
    if (!candidate) continue
    const rawName = basename(candidate).toLowerCase()
    names.add(rawName.split(':')[0].replace(/[\s.]+$/, ''))
    // `$env:X\.env`/`%X%\.env` won't resolve — basename of the literal tail.
    const tail = candidate.replace(/[\\/]+/g, '\\').split('\\').pop()?.toLowerCase()
    if (tail) names.add(tail.split(':')[0].replace(/[\s.]+$/, ''))
  }
  for (const name of names) {
    if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) return true
    if (SENSITIVE_FILE_BASENAMES.has(name) || SENSITIVE_FILE_BASENAMES.has(name.replace(/^\./, ''))) {
      return true
    }
    if (SENSITIVE_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix))) return true
  }
  const normalized = normalizedPath.replace(/[\\/]+/g, '\\').toLowerCase()
  for (const dir of SENSITIVE_DIR_NAMES) {
    const sep = dir.includes('/') ? '/' : '\\'
    const needle = `${sep}${dir.replace(/[\\/]+/g, sep)}${sep}`
    if (normalized.includes(needle.replace(/\//g, '\\'))) {
      return true
    }
  }
  return false
}

/**
 * PowerShell drive names that are NOT the filesystem — env vars, registry
 * hives, functions, aliases, cert store, variables. `Get-ChildItem Env:`
 * enumerates environment variables, not paths, so boundary-checking it as a
 * file path misclassifies the read and leaks a misleading "outside
 * workspace" verdict. Drive-qualified tokens matching these are filtered out
 * of path inspection before `inspectPath` runs.
 */
const NON_FILE_PS_DRIVES = new Set([
  'alias', 'cert', 'env', 'function', 'hkcu', 'hklm', 'hkcr', 'hkcc', 'hku',
  'hk_users', 'variable', 'wsman'
])

function isNonFilePsDrive(token: string): boolean {
  const match = token.match(/^([A-Za-z_][A-Za-z0-9_]*):/)
  return !!match && NON_FILE_PS_DRIVES.has(match[1].toLowerCase())
}

export interface PathInspection {
  input: string
  absolute?: string
  normalized?: string
  relative?: string
  boundary: PathBoundary
  /** 文件内容属于凭据形态（.env、私钥、云凭据）。 */
  sensitive?: boolean
  /** 判定阶段标记的写入候选（写工具路径、AST 写目标、cd 目标等）。 */
  isWrite?: boolean
}

export interface CommandInspection {
  command: string
  normalized: string
  executable?: string
  pathArguments?: string[]
  /** analyzer 明确拆分出的写入/删除目标；与读取侧 pathArguments 分开校验。 */
  writeTargets?: string[]
  /** 静态 `cd` / `Set-Location` 目录目标，由调用方校验工作区边界。 */
  cdTargets?: string[]
  parseable: boolean
  readOnly: boolean
  /** 产出判定的 analyzer，供调试与遥测定位。 */
  analyzer?: 'powershell-ast' | 'bash-segments' | 'unavailable'
  astReadOnly?: boolean
  /** AST/分段分析发现写入操作；路径边界校验由调用方完成。 */
  astWriteOps?: boolean
  /** 访问网络但只拉取数据（git fetch/pull/clone）。 */
  networkRead?: boolean
  /** 向远端推送/发布（git push、npm publish 等）。 */
  networkWrite?: boolean
  requiresApproval: boolean
  /** 高风险构造，即使在 bypass 模式也必须确认。 */
  bypassRequiresApproval?: boolean
  bypassReason?: string
  highRisk: boolean
  reason?: string
  /** 命令自身原因键（不含 sensitive/persistence 等路径类原因）。 */
  commandReasonCode?: ApprovalReasonCode
  /** networkWrite 为 true 时的具体子命令分类。 */
  networkWriteCode?: ApprovalReasonCode
}

export interface CommandAnalyzerVerdict {
  readOnly: boolean
  /** 命令会向路径参数写入内容；边界校验由调用方完成。 */
  writeOps?: boolean
  pathArguments?: string[]
  /** 与读取侧 pathArguments 区分时，明确的写入/删除目标路径。 */
  writeTargets?: string[]
  /** 静态 `cd` / `Set-Location` 目录目标；工作区边界由调用方验证。 */
  cdTargets?: string[]
  commands?: string[]
  rejectReason?: string
  /** 即使在 bypass 模式也需要确认。 */
  bypassRequiresApproval?: boolean
  bypassReason?: string
}

export type PolicyDecision = 'allow' | 'ask' | 'deny'

/**
 * Stable ask-category keys for the approval narrator. One per ask-producing
 * branch in this module; the narrator maps them to plain-language copy.
 * Keep in sync with docs/workbench/agent-approval-plain-language-design.md.
 */
export type ApprovalReasonCode =
  | 'sensitive-read'
  | 'sensitive-write'
  | 'persistence-write'
  | 'privilege-escalation'
  | 'network-write-git-push'
  | 'network-write-git-pull'
  | 'network-write-git-clone'
  | 'network-write-publish'
  | 'write-outside-workspace'
  | 'write-invalid-path'
  | 'cd-outside-workspace'
  | 'cd-dynamic-target'
  | 'command-unparseable'
  | 'command-dynamic-redirect'
  | 'command-mutating'
  | 'command-unknown'
  | 'command-external-write'
  | 'command-dynamic-invocation'
  | 'command-env-assignment'
  | 'command-restricted-syntax'
  | 'command-high-risk-shape'
  | 'missing-command'
  | 'unknown-tool-readonly'
  | 'unknown-tool-opaque'
  | 'memory-rules-write'
  | 'shell-generic'
  | 'browser-write'
  | 'browser-write-sensitive'
  | 'browser-consequential'
  | 'browser-navigate'
  | 'mcp-write-untrusted'
  | 'mcp-destructive'

/**
 * Map an analyzer rejectReason string to its narration category. Text is
 * only a fallback signal here — callers should prefer structured fields
 * (executable/writeOps) when refining beyond this baseline.
 */
export function reasonCodeForRejectReason(rejectReason: string): ApprovalReasonCode {
  if (
    rejectReason === 'ast-truncated' ||
    rejectReason === 'parse-error' ||
    rejectReason === 'unparseable'
  ) {
    return 'command-unparseable'
  }
  if (rejectReason === 'unresolved redirect target') return 'command-dynamic-redirect'
  if (rejectReason === 'unsafe cd target') return 'cd-dynamic-target'
  if (rejectReason.startsWith('denied command: ')) return 'command-mutating'
  if (rejectReason.startsWith('unwhitelisted command: ')) return 'command-unknown'
  if (rejectReason.startsWith('denied external command: ')) return 'command-external-write'
  if (rejectReason.startsWith('denied invocation operator: ')) return 'command-dynamic-invocation'
  if (rejectReason.startsWith('dynamic command')) return 'command-dynamic-invocation'
  if (rejectReason.startsWith('dynamic member invocation')) return 'command-dynamic-invocation'
  if (rejectReason.startsWith('non-local assignment lhs')) return 'command-env-assignment'
  if (rejectReason === 'denied segment') return 'command-mutating'
  // unsupported pipeline chain, dynamic static target, denied/unwhitelisted
  // static types & methods, denied/unknown node types and the catch-all.
  return 'command-restricted-syntax'
}

export interface PermissionDecisionResult {
  decision: PolicyDecision
  reason: string
  /** ask 分支的稳定分类键；allow/deny 结果通常为 undefined。 */
  reasonCode?: ApprovalReasonCode
  effect: ToolEffect
  risk: ToolEffectKind
  paths: PathInspection[]
  command?: CommandInspection
  target: string
}


export const MAX_ANALYZABLE_COMMAND_LENGTH = 16_000

const TOOL_PATH_ARGUMENTS = new Set(['read', 'grep', 'find', 'ls', 'write', 'edit'])
const KNOWN_COMMANDS = new Set([
  'bash', 'cat', 'cd', 'cp', 'dir', 'echo', 'find', 'git', 'grep', 'head', 'ls', 'node', 'npm',
  'npx', 'pwd', 'pnpm', 'powershell', 'pwsh', 'python', 'py', 'rg', 'sed', 'tail', 'type',
  'where', 'whoami', 'get-childitem', 'get-content', 'get-location', 'select-string',
  'test-path', 'write-output'
])
const READ_COMMANDS = new Set([
  'cat', 'dir', 'find', 'grep', 'head', 'ls', 'rg', 'tail', 'type',
  'get-childitem', 'get-content', 'select-string', 'test-path'
])
// Read-only but network-touching: still gated by `requiresApproval`, but
// distinguished so policy can treat them differently from opaque commands.
const NETWORK_READ_GIT = new Set(['fetch', 'ls-remote'])
// Anything that mutates a remote, publishes artifacts, or writes the
// worktree from remote data (pull merges; clone materializes a new tree).
const NETWORK_WRITE_SUBCOMMANDS = new Set(['push', 'pull', 'clone', 'publish', 'deploy', 'release', 'unpublish'])
const READ_ONLY_POWERSHELL_COMMANDS = new Set([
  'compare-object', 'convertto-csv', 'convertto-html', 'convertto-json', 'convertto-xml',
  'format-custom', 'format-hex', 'format-list', 'format-table', 'format-wide',
  'foreach-object', 'get-alias', 'get-childitem', 'get-command', 'get-content',
  'get-culture', 'get-date', 'get-executionpolicy', 'get-filehash', 'get-help',
  'get-history', 'get-host', 'get-item', 'get-job', 'get-location', 'get-member',
  'get-module', 'get-process', 'get-psdrive', 'get-pssnapin', 'get-random',
  'get-service', 'get-uiculture', 'get-unique', 'get-variable', 'get-verb',
  'group-object', 'join-string', 'measure-object', 'out-default', 'out-host',
  'out-null', 'out-string', 'resolve-path', 'select-object', 'select-string',
  'sort-object', 'split-path', 'test-path', 'where-object', 'write-debug',
  'write-host', 'write-output', 'write-verbose', 'write-warning'
])

function comparePath(value: string, platform: NodeJS.Platform = process.platform): string {
  const norm = value.replace(/[\\/]+/g, '\\').replace(/[\\/]$/, '')
  return platform === 'linux' ? norm : norm.toLowerCase()
}

function isWithin(root: string, target: string): boolean {
  const normalizedRoot = comparePath(root)
  const normalizedTarget = comparePath(target)
  return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}\\`)
}

function defaultPosixWriteProtectedRoots(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') return []
  return [
    '/etc', '/private/etc',
    '/usr', '/bin', '/sbin', '/boot', '/lib', '/lib64',
    '/System', '/Library',
    '/var/db', '/var/root', '/private/var/db', '/private/var/root', '/private/var/run'
  ].map((root) => resolve(root))
}

const PERSISTENCE_HOME_FILES = new Set([
  '.bashrc', '.bash_profile', '.bash_login', '.profile',
  '.zshrc', '.zprofile', '.zshenv', '.zlogin',
  '.cshrc', '.tcshrc', '.kshrc',
  '.ssh/rc', '.config/fish/config.fish'
])

const PERSISTENCE_HOME_DIRS = [
  '.config/autostart',
  '.config/systemd/user',
  '.config/fish/conf.d',
  'library/launchagents'
]

function isPersistenceWriteTarget(inspection: PathInspection): boolean {
  const raw = inspection.input.trim().replace(/^["']|["']$/g, '')
  const rawForward = raw.replace(/\\/g, '/').toLowerCase()
  const homeTokenMatch = rawForward.match(/^(?:~|\$(?:\{)?(?:env:)?(?:home|userprofile)(?:\})?|%userprofile%)\/(.+)$/)
  if (homeTokenMatch) {
    const rel = homeTokenMatch[1].replace(/\/+$/, '')
    if (PERSISTENCE_HOME_FILES.has(rel)) return true
    if (PERSISTENCE_HOME_DIRS.some((dir) => rel === dir || rel.startsWith(`${dir}/`))) return true
  }
  const candidate = inspection.normalized ?? inspection.absolute
  if (!candidate) return false
  const home = canonicalExistingPath(resolve(homedir())) ?? resolve(homedir())
  if (isWithin(home, candidate)) {
    const rel = relative(home, candidate).replace(/\\/g, '/').toLowerCase()
    if (PERSISTENCE_HOME_FILES.has(rel)) return true
    if (PERSISTENCE_HOME_DIRS.some((dir) => rel === dir || rel.startsWith(`${dir}/`))) return true
  }
  const fwd = candidate.replace(/\\/g, '/').toLowerCase()
  if (fwd.startsWith('/var/spool/cron') || fwd.startsWith('/private/var/at')) return true
  return false
}

function canonicalExistingPath(candidate: string): string | undefined {
  try {
    if (lstatSync(candidate).isSymbolicLink()) return undefined
  } catch {
    // Target may not exist yet; the nearest existing parent is checked below.
  }
  if (existsSync(candidate)) {
    try {
      return realpathSync.native(candidate)
    } catch {
      return undefined
    }
  }
  const missing: string[] = []
  let cursor = candidate
  while (!existsSync(cursor)) {
    const parent = resolve(cursor, '..')
    if (parent === cursor) return undefined
    missing.unshift(basename(cursor))
    cursor = parent
  }
  try {
    return resolve(realpathSync.native(cursor), ...missing)
  } catch {
    return undefined
  }
}

function defaultProtectedRoots(): string[] {
  const roots = [
    resolve(homedir(), '.pi', 'agent'),
    resolve(homedir(), '.ssh'),
    process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows',
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)']
  ]
  return roots.filter((root): root is string => !!root).map((root) => resolve(root))
}

/**
 * OS installation roots that are write-protected but readable in principle.
 * Membership in these roots only hard-denies WRITE candidates — a read of
 * `C:\Windows\System32\drivers\etc\hosts` or executing a binary under
 * `C:\Program Files` is ordinary activity, not "access to a protected
 * directory". Credential-shaped content is covered separately by
 * `~/.ssh`/`~/.pi/agent` (fully protected) and the sensitive-file check.
 */
function defaultSystemWriteProtectedRoots(): string[] {
  const roots = [
    process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows',
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)']
  ]
  return roots.filter((root): root is string => !!root).map((root) => resolve(root))
}

function lookupEnvVar(name: string): string | undefined {
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(process.env)) {
    if (k.toLowerCase() === lower && v) return v
  }
  return undefined
}

function expandPathInput(input: string): string | undefined {
  const value = input.trim()
  if (/^~(?:[\\/]|$)/.test(value)) {
    const suffix = value.slice(1).replace(/^[\\/]+/, '')
    return suffix ? resolve(homedir(), suffix) : resolve(homedir())
  }
  if (/^%USERPROFILE%(?:[\\/]|$)/i.test(value)) {
    const suffix = value.slice('%USERPROFILE%'.length).replace(/^[\\/]+/, '')
    return suffix ? resolve(homedir(), suffix) : resolve(homedir())
  }
  if (/^(?:\$(?:env:)?(?:HOME|USERPROFILE)|\$\{(?:env:)?(?:HOME|USERPROFILE)\})(?:[\\/]|$)/i.test(value)) {
    const suffix = value
      .replace(/^(?:\$(?:env:)?(?:HOME|USERPROFILE)|\$\{(?:env:)?(?:HOME|USERPROFILE)\})/i, '')
      .replace(/^[\\/]+/, '')
    return suffix ? resolve(homedir(), suffix) : resolve(homedir())
  }
  const winEnvMatch = value.match(
    /^(?:%(WINDIR|SystemRoot|ProgramFiles|ProgramFiles\(x86\))%|\$(?:env:)?(WINDIR|SystemRoot|ProgramFiles)|\$\{(?:env:)?(WINDIR|SystemRoot|ProgramFiles|ProgramFiles\(x86\))\})([\\/].*)?$/i
  )
  if (winEnvMatch) {
    const varName = winEnvMatch[1] || winEnvMatch[2] || winEnvMatch[3]
    const resolvedRoot = varName ? lookupEnvVar(varName) : undefined
    if (resolvedRoot) {
      const suffix = winEnvMatch[4] ? winEnvMatch[4].replace(/^[\\/]+/, '') : ''
      return suffix ? resolve(resolvedRoot, suffix) : resolve(resolvedRoot)
    }
    return undefined
  }
  if (/^(?:%[^%]+%|\$\{[^}]+\}|\$[A-Za-z_][A-Za-z0-9_:]*)/.test(value)) return undefined
  return value
}

/**
 * Known diagnostic/config files inside protected roots that are safe to read
 * (not write) without triggering an unconditional hard-deny:
 *  - Windows `drivers\etc\hosts`: non-secret DNS mapping file (allowed read)
 *  - `~/.ssh/config`: still flagged `sensitive: true` so reading requires explicit
 *    user approval (`ask`) in every mode, while private keys & writes stay denied.
 */
function isReadOnlyDiagnosticProtectedPath(normalizedPath: string): boolean {
  const cmp = comparePath(normalizedPath)
  const winRoot = lookupEnvVar('SystemRoot') || lookupEnvVar('WINDIR') || 'C:\\Windows'
  const hostsPath = comparePath(resolve(winRoot, 'System32', 'drivers', 'etc', 'hosts'))
  if (cmp === hostsPath) return true
  const sshConfigPath = comparePath(resolve(homedir(), '.ssh', 'config'))
  return cmp === sshConfigPath
}

export function inspectPath(
  input: string,
  cwd: string,
  workspaceRoot: string,
  allowedReadRoots: readonly string[] = [],
  protectedRoots: readonly string[] = defaultProtectedRoots()
): PathInspection {
  const result: PathInspection = { input, boundary: 'invalid' }
  if (!input.trim()) return result
  // Run the sensitive-file check on the raw input FIRST — it must fire even
  // when the path cannot be expanded/resolved (`$env:`/`%VAR%` forms that
  // `expandPathInput` returns undefined for), because the basename of the
  // literal string is still where `.env`/`id_rsa` show up.
  result.sensitive = isSensitiveFilePath(input, input)
  // `Name:` alone is a PowerShell drive qualifier (Env:, HKCU:, Cert:, …),
  // not a filesystem path. Boundary-checking it as a file would either
  // misclassify it as workspace-relative (false allow on non-file stores) or
  // leak a misleading "outside workspace" verdict. Mark it invalid so the
  // caller falls back to command analysis or a denial.
  if (/^[A-Za-z_][A-Za-z0-9_]*:$/.test(input.trim())) return result
  try {
    const expanded = expandPathInput(input)
    if (!expanded) return result
    const absolute = resolve(cwd, expanded)
    const normalized = canonicalExistingPath(absolute)
    result.absolute = absolute
    result.normalized = normalized
    // Re-run on the resolved form too — env expansion may surface a
    // sensitive basename the raw string did not show (e.g. `%X%\.env`).
    result.sensitive = result.sensitive || isSensitiveFilePath(normalized ?? absolute, input)
    if (!normalized) return result
    const realWorkspace = canonicalExistingPath(resolve(workspaceRoot))
    if (!realWorkspace) return result
    const realProtected = protectedRoots
      .map((root) => canonicalExistingPath(resolve(root)))
      .filter((root): root is string => !!root)
    if (realProtected.some((root) => isWithin(root, normalized))) {
      result.boundary = 'protected'
    } else if (isWithin(realWorkspace, normalized)) {
      result.boundary = 'workspace'
      result.relative = relative(realWorkspace, normalized).replace(/\\/g, '/') || '.'
    } else {
      const realAllowed = allowedReadRoots
        .map((root) => canonicalExistingPath(resolve(root)))
        .filter((root): root is string => !!root)
      const readRoot = realAllowed.find((root) => isWithin(root, normalized))
      if (readRoot) {
        result.boundary = 'allowed-read-root'
        result.relative = relative(readRoot, normalized).replace(/\\/g, '/') || '.'
      } else {
        result.boundary = 'outside'
      }
    }
    return result
  } catch {
    return result
  }
}

function pathArguments(toolName: string, args: unknown): string[] {
  if (!args || typeof args !== 'object') return []
  const record = args as Record<string, unknown>
  if (typeof record.path === 'string') return [record.path]
  if (Array.isArray(record.paths)) {
    return record.paths.filter((path): path is string => typeof path === 'string')
  }
  // Unknown / MCP tools may carry file targets under differently-named fields
  // (file, filePath, target, destination, source, dir, ...). Scan every string
  // arg whose key *looks* path-like instead of trusting a fixed field list —
  // a tool schema widening must not silently skip the boundary check.
  if (!TOOL_PATH_ARGUMENTS.has(toolName)) {
    const candidates: string[] = []
    for (const [key, value] of Object.entries(record)) {
      if (!/path|file|dir|folder|target|dest|source/i.test(key)) continue
      if (typeof value === 'string' && value.trim()) candidates.push(value)
      else if (Array.isArray(value)) {
        candidates.push(...value.filter((item): item is string => typeof item === 'string' && !!item.trim()))
      }
    }
    return candidates
  }
  return []
}

function commandArgument(args: unknown): string | undefined {
  if (typeof args === 'string') return args
  if (!args || typeof args !== 'object') return undefined
  const record = args as Record<string, unknown>
  const value = record.command ?? record.cmd ?? record.script
  return typeof value === 'string' ? value : undefined
}

function commandExecutable(command: string): string | undefined {
  const first = command.trim().match(/^(?:["']([^"']+)["']|([^\s]+))/)
  const token = first?.[1] || first?.[2]
  if (!token) return undefined
  return basename(token).replace(/\.(?:exe|cmd|bat|ps1|sh)$/i, '').toLowerCase()
}

export function commandTokens(command: string): string[] {
  return (command.match(/["'][^"']*["']|[^\s]+/g) ?? []).map((token) =>
    token.length >= 2 && ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'")))
      ? token.slice(1, -1)
      : token
  )
}

function gitSubcommand(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index++) {
    const raw = args[index]
    const value = raw.toLowerCase()
    // `-C` is case-sensitive (capital C) — do NOT lowercase-compare it.
    if (raw === '-C' || value === '-c' || value === '--git-dir' || value === '--work-tree') {
      index++
      continue
    }
    if (value.startsWith('--git-dir=') || value.startsWith('--work-tree=') || value.startsWith('-c')) continue
    if (value.startsWith('-')) continue
    return value
  }
  return undefined
}

function simpleCommand(executable: string | undefined, args: readonly string[]): boolean {
  if (!executable) return false
  if (['find', 'rg', 'git', 'npm', 'pnpm', 'node', 'python', 'py', 'tsc'].includes(executable)) {
    const gated = gateExternalCommand(executable, args, isSensitiveFilePath)
    return gated?.allowed === true
  }
  if (READ_COMMANDS.has(executable) || ['cd', 'echo', 'get-location', 'pwd', 'where', 'whoami', 'write-output'].includes(executable)) {
    return true
  }
  return false
}

function commandPathArguments(executable: string | undefined, args: readonly string[]): string[] {
  if (!executable) return []
  if (executable === 'git') {
    const gated = gateExternalCommand('git', args, isSensitiveFilePath)
    return gated?.pathArgs ?? []
  }
  // Only tokens that are actually file-shaped or credential-shaped reach the
  // boundary check. Invocation-position tokens are skipped: after `&` or a
  // statement separator (`;`, `|`, `&&`, `||`) the next token is the command
  // BEING RUN, not a file access target. Treating it as one hard-denied
  // benign invocations such as `& "C:\Program Files\...\chrome.exe"` because
  // the executable lives under a protected root, even though nothing is read
  // from or written to that path.
  const positional: string[] = []
  let skipNext = false
  for (const arg of args) {
    if (arg === '--') continue
    if (skipNext) {
      skipNext = false
      continue
    }
    if (arg === '&' || arg === ';' || arg === '|' || arg === '&&' || arg === '||') {
      skipNext = true
      continue
    }
    if (arg.startsWith('-')) continue
    if (arg.endsWith(';')) skipNext = true
    if (
      /^[a-z][a-z0-9+.-]*:\/\//i.test(arg) ||
      isNonFilePsDrive(arg) ||
      /^[A-Za-z_][A-Za-z0-9_]*:$/.test(arg) ||
      /^[{}|;]/.test(arg) ||
      !looksLikeInspectablePath(arg, isSensitiveFilePath)
    ) {
      continue
    }
    positional.push(arg)
  }
  return positional
}

function readOnlyPowerShell(command: string): boolean {
  const cmdlets = [...command.matchAll(/\b([A-Za-z]+-[A-Za-z][A-Za-z0-9-]*)\b/g)].map((match) =>
    match[1].toLowerCase()
  )
  if (!cmdlets.length || cmdlets.some((cmdlet) => !READ_ONLY_POWERSHELL_COMMANDS.has(cmdlet))) {
    return false
  }

  // Do not treat external programs, script invocation, redirection or dynamic
  // evaluation as a read-only PowerShell expression. `.` is also the ordinary
  // current-directory argument (Get-ChildItem . | Select-Object Name) — only
  // treat `.` / `&` as invocation operators where a new statement can begin.
  if (
    /(?:^|[;|{}\r\n(=])\s*[.&]\s|(?:^|\s)[^\s"']+\.(?:exe|cmd|bat|ps1)\b|(?:>|>>|2>|2>>)|\$\(|`|-encodedcommand\b|\b(?:invoke-expression|iex|start-process)\b/i.test(
      command
    )
  ) {
    return false
  }

  const staticCalls = [...command.matchAll(/\[([^\]]+)\]\s*::\s*([A-Za-z][A-Za-z0-9_]*)/g)].map(
    (match) => `${match[1].replace(/^system\./i, '').toLowerCase()}::${match[2].toLowerCase()}`
  )
  if (staticCalls.some((call) => call !== 'regex::matches')) return false

  const functions = new Set(
    [...command.matchAll(/\bfunction\s+([A-Za-z_][A-Za-z0-9_-]*)/gi)].map((match) =>
      match[1].toLowerCase()
    )
  )
  const statementHeads = [...command.matchAll(/(?:^|[;|{}\r\n]|=\s*)(?:\s|\(+)*([A-Za-z_][A-Za-z0-9_-]*)/g)]
    .filter((match) => !command.slice((match.index ?? 0) + match[0].length).trimStart().startsWith('='))
    .map((match) => match[1].toLowerCase())
  const languageWords = new Set([
    'begin', 'else', 'end', 'filter', 'finally', 'for', 'foreach', 'function', 'if',
    'process', 'return', 'switch', 'trap', 'try', 'until', 'while'
  ])
  return statementHeads.every(
    (head) => languageWords.has(head) || functions.has(head) || READ_ONLY_POWERSHELL_COMMANDS.has(head)
  )
}

function formatRejectReason(rejectReason: string): string {
  if (rejectReason === 'ast-truncated') return '命令语法树过长，需要人工确认。'
  if (rejectReason === 'parse-error') return '命令存在语法解析错误，需要人工确认。'
  if (rejectReason === 'unparseable') return '命令包含无法安全解析的语法结构（如控制流、复杂展开或注释），需要确认。'
  if (rejectReason === 'unresolved redirect target') return '命令包含动态重定向目标，需要确认。'
  if (rejectReason === 'unsafe cd target') return '目录切换（cd）仅支持工作区内的静态文件系统路径，需要确认。'
  if (rejectReason === 'denied segment') return '命令包含非只读或未在白名单内的子命令，需要确认。'
  if (rejectReason.startsWith('denied command: ')) {
    return `命令包含非只读命令（${rejectReason.slice('denied command: '.length)}），需要确认。`
  }
  if (rejectReason.startsWith('unwhitelisted command: ')) {
    return `命令未列入只读白名单（${rejectReason.slice('unwhitelisted command: '.length)}），需要确认。`
  }
  if (rejectReason.startsWith('denied external command: ')) {
    return `外部命令包含写入或执行参数（${rejectReason.slice('denied external command: '.length)}），需要确认。`
  }
  if (rejectReason.startsWith('denied invocation operator: ')) {
    return `命令包含动态调用操作符（${rejectReason.slice('denied invocation operator: '.length)}），需要确认。`
  }
  if (rejectReason.startsWith('non-local assignment lhs')) {
    return '命令包含环境变量、作用域或属性赋值操作，需要确认。'
  }
  if (rejectReason.startsWith('denied node type: ') || rejectReason.startsWith('unknown node type: ')) {
    return `命令包含受限或未支持的语法节点（${rejectReason.split(': ').slice(1).join(': ')}），需要确认。`
  }
  return `命令包含非只读操作（${rejectReason}），需要确认。`
}

export function analyzeCommand(
  command: string,
  toolName?: 'powershell' | 'bash',
  analyzerVerdict?: CommandAnalyzerVerdict | null
): CommandInspection {
  const normalized = command.trim().replace(/\s+/g, ' ')
  const tokens = commandTokens(normalized)
  const executable = commandExecutable(normalized)
  const args = tokens.slice(1)
  const pathArguments = commandPathArguments(executable, args)
  if (!normalized) {
    return { command, normalized, parseable: false, readOnly: false, requiresApproval: true, highRisk: true, reason: '命令为空。' }
  }
  if (normalized.length > MAX_ANALYZABLE_COMMAND_LENGTH) {
    return { command, normalized, executable, pathArguments, parseable: false, readOnly: false, requiresApproval: true, highRisk: true, reason: '命令过长，无法安全审查。' }
  }
  const highRiskPattern =
    /(?:^|[\s;&|])(?:rm|rmdir|rd|del|erase|remove-item|clear-content|set-content|out-file|format-volume|stop-computer|restart-computer|shutdown|sudo|runas|start-process|invoke-expression|iex)\b|(?:>|>>|2>|2>>)|[;&|]|\$\(|`|-encodedcommand\b|frombase64string|(?:curl|wget|invoke-webrequest|invoke-restmethod)\b[^\r\n]*(?:-x\s*(?:post|put|patch|delete)|--data(?:-raw)?|--upload-file|-body)\b|(?:python|py|node|powershell|pwsh)\b[^\r\n]*(?:\s-c\s|\s-e\s|\s--eval(?:uate)?\b)/i
  const destructiveGit = /^git(?:\.exe)?\s+(?:[^\r\n]*\s)?(?:clean\b|reset\s+--hard\b|checkout\s+--\s|restore\b)/i.test(normalized)
  const syntaxRisk = highRiskPattern.test(normalized) || destructiveGit
  const hasAnalyzerVerdict = analyzerVerdict !== undefined && analyzerVerdict !== null
  const astReadOnly = analyzerVerdict?.readOnly === true
  const astRejected = hasAnalyzerVerdict && !astReadOnly
  // When the AST/segment analyzer returned a definitive `readOnly: false`,
  // never let legacy regex/simpleCommand heuristics overturn it.
  const readOnly = astReadOnly || (!hasAnalyzerVerdict && readOnlyPowerShell(normalized))
  const simple = !hasAnalyzerVerdict && simpleCommand(executable, args)
  const highRisk = astReadOnly ? false : astRejected || syntaxRisk || !simple || !executable || !KNOWN_COMMANDS.has(executable)
  // Classify git/npm-style network effects so policy can distinguish "fetch
  // from remote" from "mutate remote".
  let networkRead = false
  let networkWrite = false
  let networkWriteCode: ApprovalReasonCode | undefined
  if (executable === 'git') {
    const sub = gitSubcommand(args)
    if (sub && NETWORK_READ_GIT.has(sub)) networkRead = true
    if (sub && NETWORK_WRITE_SUBCOMMANDS.has(sub)) {
      networkWrite = true
      networkWriteCode =
        sub === 'push'
          ? 'network-write-git-push'
          : sub === 'pull'
            ? 'network-write-git-pull'
            : sub === 'clone'
              ? 'network-write-git-clone'
              : 'network-write-publish'
    }
  } else if (executable === 'npm' || executable === 'pnpm') {
    const sub = args[0]?.toLowerCase()
    if (sub && NETWORK_WRITE_SUBCOMMANDS.has(sub)) {
      networkWrite = true
      networkWriteCode = 'network-write-publish'
    }
  }
  // Narration category for the command itself, mirroring the reason cascade
  // below. Network-write is decided per-branch in `defaultDecision`, not here.
  const commandReasonCode: ApprovalReasonCode | undefined = astReadOnly
    ? undefined
    : analyzerVerdict?.rejectReason
      ? reasonCodeForRejectReason(analyzerVerdict.rejectReason)
      : analyzerVerdict?.writeOps
        ? 'command-mutating'
        : highRisk
          ? syntaxRisk
            ? 'command-high-risk-shape'
            : 'command-unknown'
          : undefined
  return {
    command,
    normalized,
    executable,
    pathArguments: [...pathArguments, ...(analyzerVerdict?.pathArguments ?? [])],
    writeTargets: analyzerVerdict?.writeTargets,
    cdTargets: analyzerVerdict?.cdTargets,
    analyzer: analyzerVerdict == null ? 'unavailable' : toolName === 'powershell' ? 'powershell-ast' : 'bash-segments',
    astReadOnly: astReadOnly || undefined,
    astWriteOps: analyzerVerdict?.writeOps || undefined,
    parseable: astReadOnly || (!hasAnalyzerVerdict && !!executable && KNOWN_COMMANDS.has(executable) && !highRisk),
    readOnly,
    networkRead,
    networkWrite,
    networkWriteCode,
    commandReasonCode,
    requiresApproval:
      !astReadOnly &&
      (astRejected || (!readOnly && (syntaxRisk || !executable || !KNOWN_COMMANDS.has(executable)))),
    bypassRequiresApproval: analyzerVerdict?.bypassRequiresApproval || undefined,
    bypassReason: analyzerVerdict?.bypassReason,
    highRisk,
    reason: astReadOnly
      ? undefined
      : analyzerVerdict?.rejectReason
        ? formatRejectReason(analyzerVerdict.rejectReason)
        : analyzerVerdict?.writeOps
          ? '命令包含文件写入操作，需要确认。'
          : highRisk
            ? syntaxRisk
              ? '命令包含重定向、管道、复合执行、脚本求值或高风险操作。'
              : '命令未通过简单命令白名单检查。'
            : undefined
  }
}


function resultTarget(
  context: PermissionContext,
  paths: readonly PathInspection[],
  command?: CommandInspection
): string {
  const pathText = paths.map((path) => {
    if (path.boundary === 'workspace') return `<workspace>/${path.relative || basename(path.absolute || path.input)}`
    if (path.boundary === 'allowed-read-root') return `<resource>/${path.relative || basename(path.absolute || path.input)}`
    if (path.boundary === 'protected') return '<protected path>'
    return '<outside workspace>'
  })
  const commandText = command ? redactSensitive(command.normalized).slice(0, 240) : ''
  return [...pathText, commandText && `command: ${commandText}`].filter(Boolean).join('; ') || 'no explicit target'
}

function redactSensitive(value: string): string {
  return value
    .replace(/(bearer\s+)[^\s]+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s]+/gi, '$1[redacted]')
    .replace(/([A-Za-z0-9+/]{32,}={0,2})/g, '[redacted]')
}

function hardDenyReason(
  _context: PermissionContext,
  _risk: ToolEffectKind,
  paths: readonly PathInspection[],
  _command?: CommandInspection
): string | undefined {
  if (paths.some((path) => path.boundary === 'protected')) {
    return '目标路径属于受保护目录，任何 Mode 都不能放行。'
  }
  return undefined
}

function defaultDecision(
  context: PermissionContext,
  risk: ToolEffectKind,
  paths: readonly PathInspection[],
  command?: CommandInspection,
  persistenceWrite = false,
  writePathSet?: ReadonlySet<PathInspection>
): PolicyDecision {
  // Sensitive files are credential-shaped regardless of where they live —
  // a read would ship the secret to the remote model platform, so they
  // require explicit confirmation in every mode — bypass included. This
  // check must run BEFORE the bypass early-return.
  if (paths.some((path) => path.sensitive)) {
    return context.interactive ? 'ask' : 'deny'
  }
  if (risk === 'execute' && !command) {
    return context.interactive ? 'ask' : 'deny'
  }
  // Persistence targets (~/.zshrc, LaunchAgents, ...) and high-risk dynamic/
  // privilege-escalation shell constructs still ask even in bypass mode.
  if (persistenceWrite || command?.bypassRequiresApproval) {
    return context.interactive ? 'ask' : 'deny'
  }
  if (context.modeId === 'bypass') return 'allow'
  // readonly mode: only read-only tools and read-only shell commands run;
  // every mutation is denied rather than deferred to approval.
  if (context.modeId === 'readonly') {
    if (risk === 'execute' && command && (command.readOnly || (command.parseable && !command.requiresApproval))) {
      return 'allow'
    }
    if (risk === 'read' && paths.every((p) => p.boundary !== 'invalid' && !p.sensitive)) {
      return 'allow'
    }
    return 'deny'
  }
  // Read-only shell commands run without prompting in every mode — matching
  // the previous engine's safe-command allowlist, but driven by the richer
  // command analyzer (read-only PowerShell pipelines + simple read commands).
  if (risk === 'execute' && command && (command.readOnly || (command.parseable && !command.requiresApproval))) {
    return 'allow'
  }
  // Network mutations (push/publish/...) always need a human — they have an
  // external blast radius that a local rule cannot contain.
  if (command?.networkWrite) {
    return context.interactive ? 'ask' : 'deny'
  }
  if (
    context.modeId === 'auto' &&
    risk === 'write' &&
    ['write', 'edit'].includes(context.toolName) &&
    paths.length > 0 &&
    paths.every((path) => path.boundary === 'workspace')
  ) {
    return 'allow'
  }
  // Workspace-scoped file writes via shell — `... | Out-File tmp.txt` is the
  // shell equivalent of the `write` tool hitting a workspace path. AST proved
  // the command's only effect is writing to extracted path args; when every
  // path is inside the workspace, auto allows it just like `write`/`edit`.
  if (
    context.modeId === 'auto' &&
    risk === 'execute' &&
    command?.astWriteOps &&
    command.pathArguments !== undefined &&
    command.pathArguments.length > 0 &&
    (writePathSet && command.writeTargets !== undefined
      ? writePathSet.size > 0 &&
        [...writePathSet].every((path) => path.boundary === 'workspace') &&
        paths.every(
          (path) =>
            path.boundary === 'workspace' ||
            (!writePathSet.has(path) && (path.boundary === 'outside' || path.boundary === 'allowed-read-root'))
        )
      : paths.every((path) => path.boundary === 'workspace'))
  ) {
    return 'allow'
  }
  if (
    context.modeId === 'auto' &&
    risk === 'execute' &&
    command &&
    !command.requiresApproval &&
    paths.every((path) => path.boundary === 'workspace' || (command.readOnly && path.boundary === 'outside'))
  ) {
    return 'allow'
  }
  // Network-read commands (git fetch/ls-remote) may auto-run in `auto` —
  // they touch the network but do not modify local files. `pull`/`clone`
  // write the worktree and stay on the approval path.
  if (context.modeId === 'auto' && risk === 'execute' && command?.networkRead && !command.highRisk) {
    return 'allow'
  }
  if (
    risk === 'control' ||
    (risk === 'read' &&
      effectKinds(getToolEffect(context.toolName)).every((kind) => kind === 'read' || kind === 'control') &&
      // Any boundary is readable: the workspace boundary governs writes and
      // command execution, not reads. Sensitive files are handled above.
      paths.every((path) => path.boundary !== 'invalid'))
  ) {
    return 'allow'
  }
  return context.interactive ? 'ask' : 'deny'
}

export function decidePermission(
  context: PermissionContext,
  analyzerVerdict?: CommandAnalyzerVerdict | null
): PermissionDecisionResult {
  const effect = getToolEffect(context.toolName)

  // MCP 权限按注解与信任状态动态决议；解析失败按未信任非只读保守处理。
  const mcpName = parseMcpToolName(context.toolName)
  if (mcpName) {
    const info = mcpToolResolver?.(mcpName.server, mcpName.tool) ?? {
      readOnly: false,
      destructive: false,
      trusted: false
    }
    const base = {
      effect,
      risk: (info.destructive ? 'delete' : info.readOnly ? 'read' : 'write') as ToolEffectKind,
      paths: [] as PathInspection[],
      target: `mcp ${mcpName.server}/${mcpName.tool}`
    }
    if (context.modeId === 'readonly') {
      return { ...base, decision: 'deny', reason: 'readonly 模式拒绝一切外部服务调用。' }
    }
    if (info.destructive) {
      return {
        ...base,
        decision: context.interactive ? 'ask' : 'deny',
        reasonCode: context.interactive ? ('mcp-destructive' as const) : undefined,
        reason: '服务器声明该工具可能造成删除或不可逆后果，信任标记不豁免，每次都需要你确认。'
      }
    }
    if (info.readOnly) {
      return { ...base, decision: 'allow', reason: '服务器声明该工具为只读，无本地副作用。' }
    }
    if (info.trusted) {
      return { ...base, decision: 'allow', reason: '该服务器已被你标记为信任，非只读工具自动放行。' }
    }
    return {
      ...base,
      decision: context.interactive ? 'ask' : 'deny',
      reasonCode: context.interactive ? ('mcp-write-untrusted' as const) : undefined,
      reason: '该外部服务器未标记信任且工具非只读，具体影响取决于服务器行为。'
    }
  }

  // 内核资源工具没有 mcp__ 前缀，按只读处理；归属服务器仅用于展示。
  if (MCP_RESOURCE_TOOL_NAMES.has(context.toolName)) {
    const serverArg =
      context.args && typeof context.args === 'object'
        ? (context.args as Record<string, unknown>).server
        : undefined
    const server = typeof serverArg === 'string' ? serverArg.trim() : ''
    const base = {
      effect,
      risk: 'read' as ToolEffectKind,
      paths: [] as PathInspection[],
      target: server ? `mcp ${server}/${context.toolName}` : `mcp ${context.toolName}`
    }
    if (context.modeId === 'readonly') {
      return { ...base, decision: 'deny', reason: 'readonly 模式拒绝一切外部服务调用。' }
    }
    return { ...base, decision: 'allow', reason: '内核声明该资源工具为只读，无本地副作用。' }
  }

  // write_memory 特判：副作用被工具实现结构性地收敛在记忆文件与索引标记区内，
  // 通用"工作区边界"语义不适用（无 path 参数），按 target 分档裁决。
  // - rules（改写全局 agentDir/AGENTS.md 用户规则）：任何模式都弹用户批准，
  //   bypass 也不例外——改写全局行为规则的爆炸半径超出单会话，必须由人拍板；
  //   该工具无 path 参数，用户白名单（按 path 匹配）无法绕过此审批。
  // - global/project：低风险可逆写入，auto/bypass 直通；readonly 模式拒绝。
  if (context.toolName === 'write_memory') {
    const targetValue =
      context.args && typeof context.args === 'object'
        ? (context.args as Record<string, unknown>).target
        : undefined
    const memoryTarget = typeof targetValue === 'string' ? targetValue : ''
    const base = {
      effect,
      risk: 'write' as ToolEffectKind,
      paths: [] as PathInspection[],
      target: `write_memory target=${memoryTarget || '(missing)'}`
    }
    if (memoryTarget === 'rules') {
      return {
        ...base,
        decision: context.modeId === 'readonly' ? 'deny' : context.interactive ? 'ask' : 'deny',
        reasonCode: context.interactive ? ('memory-rules-write' as const) : undefined,
        reason:
          context.modeId === 'readonly'
            ? 'readonly 模式拒绝一切写入，包括改写全局用户规则。'
            : '改写全局用户规则（agentDir/AGENTS.md）影响所有项目的后续会话，每次都需要你确认。'
      }
    }
    if (context.modeId === 'readonly') {
      return { ...base, decision: 'deny', reason: 'readonly 模式拒绝一切写入，包括记忆写入。' }
    }
    return {
      ...base,
      decision: 'allow',
      reason: '记忆写入副作用收敛在专用记忆文件与索引标记区内，低风险可逆，按登记副作用放行。'
    }
  }

  const toolPaths = [...pathArguments(context.toolName, context.args)]
  const commandValue = commandArgument(context.args)
  const command =
    commandValue === undefined
      ? undefined
      : analyzeCommand(
          commandValue,
          context.toolName === 'powershell' || context.toolName === 'bash' ? context.toolName : undefined,
          analyzerVerdict
        )
  const requestedPaths = [...toolPaths, ...(command?.pathArguments ?? [])]
  const protectedList = [...defaultProtectedRoots(), ...(context.protectedRoots ?? [])]
  const cdTargets = command?.cdTargets ?? []
  const cdInspections: PathInspection[] = []
  const cdDirsForPaths: string[] = []
  let simCwd = context.cwd
  let allCdInWorkspace = true
  for (const cdTarget of cdTargets) {
    const inspection = inspectPath(
      cdTarget,
      simCwd,
      context.workspaceRoot,
      context.allowedReadRoots,
      protectedList
    )
    cdInspections.push(inspection)
    if (inspection.boundary === 'workspace' && !inspection.sensitive && inspection.normalized) {
      simCwd = inspection.normalized
      if (comparePath(simCwd) !== comparePath(context.cwd)) {
        cdDirsForPaths.push(simCwd)
      }
    } else {
      allCdInWorkspace = false
    }
  }
  const basePathInspections = requestedPaths.map((path) =>
    inspectPath(path, context.cwd, context.workspaceRoot, context.allowedReadRoots, protectedList)
  )
  const extraPathInspections: PathInspection[] = []
  if (cdDirsForPaths.length > 0 && requestedPaths.length > 0) {
    const uniqueDirs = [...new Set(cdDirsForPaths.map((d) => comparePath(d)))].map(
      (norm) => cdDirsForPaths.find((d) => comparePath(d) === norm)!
    )
    for (const dir of uniqueDirs) {
      for (const path of requestedPaths) {
        extraPathInspections.push(
          inspectPath(path, dir, context.workspaceRoot, context.allowedReadRoots, protectedList)
        )
      }
    }
  }
  const rawPaths = [...basePathInspections, ...cdInspections, ...extraPathInspections]
  const effectiveCommand: CommandInspection | undefined =
    command && cdTargets.length > 0 && !allCdInWorkspace
      ? {
          ...command,
          readOnly: false,
          astReadOnly: undefined,
          requiresApproval: true,
          highRisk: true,
          // Dynamic cd targets (variables/tildes the analyzer could not
          // resolve) narrate differently from a concrete out-of-workspace cd.
          commandReasonCode:
            analyzerVerdict?.rejectReason === 'unsafe cd target'
              ? 'cd-dynamic-target'
              : 'cd-outside-workspace',
          reason: command.reason ?? '目录切换（cd）目标位于工作区之外或无法静态解析，需要确认。'
        }
      : command
  const isReadOnlyAccess =
    effectKinds(effect).every((kind) => kind === 'read' || kind === 'control') ||
    (highestRiskEffect(effect) === 'execute' && effectiveCommand?.readOnly === true)
  const isWriteTool = context.toolName === 'write' || context.toolName === 'edit'
  const isShellTool = context.toolName === 'bash' || context.toolName === 'powershell'
  const explicitWriteTargets =
    effectiveCommand?.astWriteOps && effectiveCommand.writeTargets !== undefined
      ? new Set(effectiveCommand.writeTargets)
      : undefined
  const realPosixWriteProtected = defaultPosixWriteProtectedRoots()
    .map((root) => canonicalExistingPath(resolve(root)))
    .filter((root): root is string => !!root)
  const realSystemWriteProtected = defaultSystemWriteProtectedRoots()
    .map((root) => canonicalExistingPath(resolve(root)))
    .filter((root): root is string => !!root)
  const systemWriteProtectedKeys = new Set(realSystemWriteProtected.map((root) => comparePath(root)))
  const realFullyProtected = [...protectedList]
    .map((root) => canonicalExistingPath(resolve(root)))
    .filter((root): root is string => !!root && !systemWriteProtectedKeys.has(comparePath(root)))

  const cdInspectionSet = new Set<PathInspection>(cdInspections)
  const isWriteCandidate = (p: PathInspection): boolean => {
    if (isWriteTool) return true
    if (isShellTool && effectiveCommand && !effectiveCommand.readOnly) {
      if (explicitWriteTargets) {
        return explicitWriteTargets.has(p.input) || cdInspectionSet.has(p)
      }
      return true
    }
    return false
  }

  const writePathSet = new Set<PathInspection>()
  let persistenceWrite = false
  const paths = rawPaths.map((p) => {
    let next = p
    if (
      isReadOnlyAccess &&
      next.boundary === 'protected' &&
      next.normalized &&
      isReadOnlyDiagnosticProtectedPath(next.normalized)
    ) {
      next = { ...next, boundary: 'outside' as const }
    }
    if (isWriteCandidate(p)) {
      if (next.normalized && realPosixWriteProtected.some((root) => isWithin(root, next.normalized!))) {
        next = { ...next, boundary: 'protected' as const }
      }
      if (isPersistenceWriteTarget(next)) {
        persistenceWrite = true
      }
      writePathSet.add(next)
    }
    // Windows/Program Files roots are write-protected only: a path that is not
    // a write candidate (a read operand, an invoked executable, a scanned
    // literal) must not be hard-denied merely for existing under them. Fully
    // protected roots (credential dirs, caller-supplied extras) are unaffected.
    if (
      !writePathSet.has(next) &&
      next.boundary === 'protected' &&
      next.normalized &&
      realSystemWriteProtected.some((root) => isWithin(root, next.normalized!)) &&
      !realFullyProtected.some((root) => isWithin(root, next.normalized!))
    ) {
      next = { ...next, boundary: 'outside' as const }
    }
    return { ...next, isWrite: isWriteCandidate(p) || undefined }
  })
  // A read/write targeting a credential-shaped file is escalated to the
  // `credential` tier so it can never slip through on a generic read rule.
  const risk: ToolEffectKind =
    paths.some((path) => path.sensitive) &&
    effectKinds(effect).every((kind) => kind === 'read' || kind === 'write' || kind === 'control')
      ? 'credential'
      : highestRiskEffect(effect)
  const base = {
    effect,
    risk,
    paths,
    command: effectiveCommand,
    target: resultTarget(context, paths, effectiveCommand)
  }
  const hardReason = hardDenyReason(context, risk, paths, effectiveCommand)
  if (hardReason) {
    return { ...base, decision: 'deny', reason: hardReason }
  }
  // `unknown` splits into two bands: declared-read-only-shaped tools (the
  // arg signature contains only path-like read fields and no command string)
  // may still fall through to the standard rules; fully opaque tools stay
  // ask/deny so an MCP or future tool cannot bypass review by being
  // unregistered. Guarantees bypass >= auto >= default in permissiveness.
  if (risk === 'unknown') {
    if (looksReadOnlyCall(context.args)) {
      const decision = defaultDecision(context, 'read', paths, effectiveCommand, persistenceWrite, writePathSet)
      return {
        ...base,
        decision,
        reasonCode: decision === 'ask' ? ('unknown-tool-readonly' as const) : undefined,
        reason:
          decision === 'allow'
            ? `Mode ${context.modeId} 将未登记但仅含只读参数的工具按 read 处理。`
            : `工具 ${context.toolName} 未登记副作用；${context.interactive ? '需要用户确认。' : '当前无交互界面，按 fail-closed 处理。'}`
      }
    }
    const decision = context.interactive ? 'ask' : 'deny'
    return {
      ...base,
      decision,
      reasonCode: decision === 'ask' ? ('unknown-tool-opaque' as const) : undefined,
      reason: `工具 ${context.toolName} 未登记副作用；${context.interactive ? '需要用户确认。' : '当前无交互界面，按 fail-closed 处理。'}`
    }
  }
  const decision = defaultDecision(context, risk, paths, effectiveCommand, persistenceWrite, writePathSet)
  const askPresentation = ((): { text: string; code: ApprovalReasonCode } => {
    if (paths.some((p) => p.sensitive)) {
      const code: ApprovalReasonCode = paths.some((p) => p.sensitive && p.isWrite)
        ? 'sensitive-write'
        : 'sensitive-read'
      return { text: '目标涉及凭据或敏感文件，需要用户确认。', code }
    }
    if (persistenceWrite) {
      return { text: '目标涉及启动项或 Shell 持久化配置写入，需要用户确认。', code: 'persistence-write' }
    }
    if (effectiveCommand?.bypassRequiresApproval && effectiveCommand.bypassReason) {
      return { text: effectiveCommand.bypassReason, code: 'privilege-escalation' }
    }
    if (risk === 'execute' && !effectiveCommand) {
      return { text: '执行类调用缺少命令参数，需要用户确认。', code: 'missing-command' }
    }
    if (effectiveCommand?.networkWrite) {
      return {
        text: '命令涉及远端仓库或包发布等外部写入操作，需要用户确认。',
        code: effectiveCommand.networkWriteCode ?? 'network-write-publish'
      }
    }
    if (
      paths.some((p) => p.boundary === 'outside' || p.boundary === 'invalid') &&
      (effectiveCommand?.astWriteOps || risk === 'write')
    ) {
      const code: ApprovalReasonCode = paths.some((p) => p.isWrite && p.boundary === 'invalid')
        ? 'write-invalid-path'
        : 'write-outside-workspace'
      return { text: '写入目标位于工作区之外或路径无法静态解析，需要用户确认。', code }
    }
    if (effectiveCommand?.reason) {
      return { text: effectiveCommand.reason, code: effectiveCommand.commandReasonCode ?? 'shell-generic' }
    }
    return { text: `Mode ${context.modeId} 对 ${risk} 副作用要求用户确认。`, code: 'shell-generic' }
  })()
  const reason =
    decision === 'allow'
      ? context.modeId === 'bypass'
        ? 'bypass 放行通过底层边界检查的调用。'
        : `Mode ${context.modeId} 默认允许该调用。`
      : context.interactive
        ? askPresentation.text
        : `Mode ${context.modeId} 对 ${risk} 副作用要求确认，但当前无交互界面，按 fail-closed 拒绝。`
  return {
    ...base,
    decision,
    reason,
    reasonCode: decision === 'ask' ? askPresentation.code : undefined
  }
}

/**
 * Heuristic: an unregistered tool whose args contain no command string and
 * only read-shaped fields (path/paths/query/pattern/…) is treated as a read
 * for policy purposes. This keeps genuinely opaque calls ask/deny while
 * letting benign file/search helpers flow through the normal read path.
 */
function looksReadOnlyCall(args: unknown): boolean {
  if (args === undefined || args === null) return true
  if (typeof args === 'string') return false
  if (typeof args !== 'object') return true
  const record = args as Record<string, unknown>
  // Positive whitelist. Two tiers:
  //  - `readSemanticKeys` are unambiguous read fields (query/pattern/limit…);
  //  - `pathLikeKeys` are read/WRITE-ambiguous (`path`/`file`/`dir`/`target` —
  //    an unknown write tool often uses the same names for its target).
  // A call is only treated as read-only when every key is whitelisted AND
  // at least one unambiguous read field is present, so a bare `{file: ...}`
  // cannot sneak a write past this heuristic.
  const READ_SEMANTIC_KEYS = new Set([
    'query', 'pattern', 'glob', 'regex', 'search', 'keyword', 'filter',
    'limit', 'offset', 'max_results', 'maxresults',
    'recursive', 'include', 'exclude', 'extensions', 'encoding'
  ])
  const PATH_LIKE_KEYS = new Set([
    'path', 'paths', 'file', 'filepath', 'file_path', 'dir', 'directory',
    'folder', 'cwd', 'root'
  ])
  // Almost-always-write field names — an unknown tool carrying these is
  // not a read, no matter what other fields it also supplies.
  const WRITE_HINT_KEYS = new Set(['target', 'destination', 'output', 'outfile', 'out'])
  let hasReadSemantic = false
  for (const key of Object.keys(record)) {
    const lower = key.toLowerCase()
    if (WRITE_HINT_KEYS.has(lower)) return false
    if (READ_SEMANTIC_KEYS.has(lower)) {
      hasReadSemantic = true
      continue
    }
    if (PATH_LIKE_KEYS.has(lower)) continue
    return false
  }
  // An args object with no keys at all is most likely a control/status call
  // (`{}`, `ping`) — treat as read-only; anything with only path-like keys
  // still requires a read-semantic key to qualify.
  return Object.keys(record).length === 0 || hasReadSemantic
}

