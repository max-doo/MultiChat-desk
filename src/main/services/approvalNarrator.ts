/**
 * Approval narrator — turns the permission engine's structured decision into
 * plain-language copy for non-programmer users. Deterministic rules only:
 * this text is part of the security boundary and must never be model-generated.
 * Category semantics live in docs/workbench/agent-approval-plain-language-design.md.
 */
import { homedir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import type { ApprovalReasonCode, PathInspection } from './permissionPolicy'
import type { AgentApprovalNarration } from '../../shared/types/agentRuntime'

export type ApprovalNarration = AgentApprovalNarration & {
  category: ApprovalReasonCode
}

export interface NarrationInput {
  reasonCode?: ApprovalReasonCode
  toolName: string
  paths: readonly PathInspection[]
  executable?: string
  commandArgs?: readonly string[]
  cwd: string
  /** browser-use 工具审批上下文：站点 + 元素语义，由 PermissionEngine 从授权 hook 透传。 */
  browser?: {
    domain: string
    sensitiveCategory: string | null
    consequential?: { category: string; matched: string; label: string }
    elementLabel?: string
    toolName: string
  }
}

const CATEGORY_LABELS: Record<ApprovalReasonCode, string> = {
  'sensitive-read': '读取敏感文件',
  'sensitive-write': '修改敏感文件',
  'persistence-write': '自动启动项',
  'privilege-escalation': '高权限操作',
  'network-write-git-push': '上传到远程仓库',
  'network-write-git-pull': '合并远程修改',
  'network-write-git-clone': '下载远程仓库',
  'network-write-publish': '联网发布',
  'write-outside-workspace': '项目外修改',
  'write-invalid-path': '位置不确定',
  'cd-outside-workspace': '项目外操作',
  'cd-dynamic-target': '位置不确定',
  'command-unparseable': '无法预分析的命令',
  'command-dynamic-redirect': '位置不确定',
  'command-mutating': '修改类命令',
  'command-unknown': '运行程序',
  'command-external-write': '运行程序',
  'command-dynamic-invocation': '动态命令',
  'command-env-assignment': '修改运行环境',
  'command-restricted-syntax': '无法预分析的命令',
  'command-high-risk-shape': '内嵌脚本命令',
  'missing-command': '内容不明的操作',
  'unknown-tool-readonly': '附加工具',
  'unknown-tool-opaque': '附加工具',
  'memory-rules-write': '修改全局规则',
  'shell-generic': '运行系统命令',
  'browser-write': '浏览器操作',
  'browser-write-sensitive': '敏感网站操作',
  'browser-consequential': '不可逆操作',
  'browser-navigate': '打开网页'
  ,
  'mcp-write-untrusted': '外部服务器操作',
  'mcp-destructive': '不可逆操作'
}

const NO_ALWAYS_ALLOW = new Set<ApprovalReasonCode>([
  'sensitive-read',
  'sensitive-write',
  'persistence-write',
  'privilege-escalation',
  'memory-rules-write',
  'browser-consequential',
  'mcp-destructive'
])

/** mcp__<server>__<tool> 拆分为服务器/工具两段（审批卡呈现用）。 */
function splitMcpToolName(toolName: string): { server: string; tool: string } {
  if (!toolName.startsWith('mcp__')) return { server: toolName, tool: '' }
  const rest = toolName.slice('mcp__'.length)
  // 服务器名禁止双下划线，分隔符取最后一个 `__`（含单下划线的服务器名不被切碎）。
  const sep = rest.lastIndexOf('__')
  if (sep <= 0) return { server: rest, tool: '' }
  return { server: rest.slice(0, sep), tool: rest.slice(sep + 2) }
}

function fileNameOf(p: PathInspection): string {
  const target = p.normalized ?? p.absolute ?? p.input
  const name = basename(target.replace(/[\\/]+$/, ''))
  return name || target
}

/** 位置归类：项目内 / 项目外 · 桌面|文档|下载|主目录|其他 / 位置无法确定。 */
function locationOf(p: PathInspection, cwd: string): { label: string; location: string } {
  if (p.boundary === 'workspace') return { label: '项目内', location: '项目内' }
  if (p.boundary === 'invalid' || !p.normalized) return { label: '位置无法确定', location: '位置无法确定' }
  const home = resolve(homedir())
  const wellKnown: Array<[string, string]> = [
    [resolve(home, 'Desktop'), '桌面'],
    [resolve(home, 'Documents'), '文档'],
    [resolve(home, 'Downloads'), '下载']
  ]
  for (const [dir, label] of wellKnown) {
    const normalizedTarget = resolve(p.normalized)
    if (normalizedTarget === dir || normalizedTarget.startsWith(dir + '\\') || normalizedTarget.startsWith(dir + '/')) {
      return { label, location: `项目外 · ${label}` }
    }
  }
  void cwd
  const parent = basename(dirname(p.normalized))
  return { label: parent ? `项目外 · ${parent}` : '项目外', location: parent ? `项目外 · ${parent}` : '项目外' }
}

interface FactEntry {
  /** 裸文件名，供 headline 引用，不含位置标签。 */
  name: string
  /** 事实条展示文本，项目外文件附带位置标签。 */
  chip: string
}

function collectFacts(input: NarrationInput, opts: { writesOnly?: boolean; namesOnly?: boolean }): { entries: FactEntry[]; location?: string } | undefined {
  // 过滤池为空时不回退到全部路径：写类类别谎报读取来源、敏感类别把普通文件
  // 标成密钥文件，都比"没有 facts"伤害大。
  const pool = input.paths.filter((p) => {
    if (opts.namesOnly) return Boolean(p.sensitive)
    if (opts.writesOnly) return Boolean(p.isWrite)
    return true
  })
  const chosen = pool.slice(0, 3)
  if (chosen.length === 0) return undefined
  const entries: FactEntry[] = []
  let location: string | undefined
  for (const p of chosen) {
    const name = fileNameOf(p)
    if (opts.namesOnly || p.sensitive) {
      entries.push({ name, chip: name })
      continue
    }
    const loc = locationOf(p, input.cwd)
    entries.push({ name, chip: `${name}（${loc.label}）` })
    location = location ?? loc.location
  }
  return { entries, location }
}

/** 意图层：按命令头与首参数生成白领可懂的 headline 前缀，仅修饰不改变类别语义。 */
function intentPrefix(executable: string | undefined, args: readonly string[] | undefined): string | undefined {
  if (!executable) return undefined
  const sub = args?.[0]?.toLowerCase()
  const pkgManagers = new Set(['npm', 'pnpm', 'yarn', 'bun'])
  if (pkgManagers.has(executable)) {
    if (sub === 'install' || sub === 'i' || sub === 'add') return '下载并安装项目依赖组件，需要联网'
    if (sub === 'run' && args?.[1]) return `运行项目脚本「${args[1]}」`
    if (sub === 'test') return '运行项目脚本「test」'
  }
  if (executable === 'git') {
    // 子命令扫描需跳过 -C/-c/--git-dir 等前置选项，与 analyzeCommand 的
    // gitSubcommand 语义一致，避免 `git -C path commit` 把 -c 当成子命令。
    let gitSub: string | undefined
    if (args) {
      for (let index = 0; index < args.length; index++) {
        const raw = args[index]
        const value = raw.toLowerCase()
        if (raw === '-C' || value === '-c' || value === '--git-dir' || value === '--work-tree') {
          index++
          continue
        }
        if (value.startsWith('--git-dir=') || value.startsWith('--work-tree=') || value.startsWith('-c')) continue
        if (value.startsWith('-')) continue
        gitSub = value
        break
      }
    }
    if (gitSub === 'fetch' || gitSub === 'ls-remote') return '从远程仓库获取最新状态，不修改你的文件'
    // push/pull/clone 各有独立网络写类别与文案，意图层不重复设防。
    if (gitSub === 'push' || gitSub === 'pull' || gitSub === 'clone') return undefined
    if (gitSub) return `对项目文件做快照或恢复操作（${gitSub}）`
    return undefined
  }
  if ((executable === 'node' || executable === 'python' || executable === 'py') && args?.[0] && !args[0].startsWith('-')) {
    return `运行脚本「${basename(args[0])}」`
  }
  if ((executable === 'pip' || executable === 'conda') && sub === 'install') return '下载并安装 Python 组件，需要联网'
  if (executable === 'dotnet' && (sub === 'build' || sub === 'run' || sub === 'restore')) return '构建或运行 .NET 项目'
  if (executable === 'cargo' && (sub === 'build' || sub === 'run')) return '构建或运行 Rust 项目'
  if ((executable === 'code' || executable === 'cursor') && args?.[0]) return '在编辑器中打开文件'
  if ((executable === 'winget' || executable === 'scoop' || executable === 'choco') && sub === 'install') {
    return '在电脑上安装新软件'
  }
  const fileOps = new Set(['mkdir', 'copy', 'copy-item', 'rename', 'rename-item', 'move', 'move-item', 'new-item'])
  if (fileOps.has(executable)) return '文件整理操作（新建/复制/移动）'
  const converters = new Set(['ffmpeg', 'magick', 'pandoc'])
  if (converters.has(executable)) return '转换媒体或文档格式'
  return undefined
}

function commandHead(input: NarrationInput): string {
  return input.executable || input.toolName
}

/**
 * Build the narration for one approval request. Falls back to the generic
 * templates whenever structured data is thin — never throws, never invents facts.
 */
export function narrateApproval(input: NarrationInput): ApprovalNarration {
  const code = input.reasonCode ?? 'shell-generic'
  const categoryLabel = CATEGORY_LABELS[code]
  const head = commandHead(input)
  const intent = intentPrefix(input.executable, input.commandArgs)
  let headline = ''
  let consequence = ''
  let facts: string[] = []
  let location: string | undefined

  const emptyFacts = { entries: [] as Array<{ name: string; chip: string }>, location: undefined as string | undefined }
  const fileFacts = collectFacts(input, { writesOnly: true }) ?? emptyFacts
  const sensitiveFacts = collectFacts(input, { namesOnly: true }) ?? emptyFacts
  const fileName = (fallback: string): string => fileFacts.entries[0]?.name ?? fallback
  const sensitiveName = (fallback: string): string => sensitiveFacts.entries[0]?.name ?? fallback
  const chipsOf = (facts: typeof fileFacts): string[] => facts.entries.map((entry) => entry.chip)

  switch (code) {
    case 'sensitive-read': {
      const name = sensitiveName('密钥文件')
      headline = `读取密码或密钥类文件「${name}」`
      consequence = '这类内容会随对话发送给 AI 服务器，泄露后无法收回'
      facts = chipsOf(sensitiveFacts)
      break
    }
    case 'sensitive-write': {
      const name = sensitiveName('密钥文件')
      headline = `修改或覆盖密码或密钥类文件「${name}」`
      consequence = '这类文件损坏或泄露后，无法靠文件撤销功能恢复'
      facts = chipsOf(sensitiveFacts)
      break
    }
    case 'persistence-write': {
      const name = fileName('启动配置文件')
      headline = `修改「${name}」，这是一个开机或启动时自动执行的文件`
      consequence = '写入的内容会在以后每次开机或打开终端时自动运行，事后难以察觉'
      facts = chipsOf(fileFacts)
      location = fileFacts.location
      break
    }
    case 'privilege-escalation':
      headline = '以管理员或更高权限运行命令'
      consequence = '高权限命令可以改动这台电脑上的任何东西，这种改动不在文件撤销功能的保护范围内'
      break
    case 'network-write-git-push':
      headline = '把本地修改上传到远程仓库'
      consequence = '团队其他人会看到这次上传，不能靠本地撤销恢复'
      break
    case 'network-write-git-pull':
      headline = '把远程仓库的最新修改合并进这个项目'
      consequence = '可能覆盖你本地的文件，合并冲突时需要手工处理'
      break
    case 'network-write-git-clone':
      headline = '从远程下载一个完整的项目文件夹到本机'
      consequence = '会引入未经你审阅的代码，其中的脚本可能在本机运行'
      break
    case 'network-write-publish':
      headline = '把软件包发布到公共仓库'
      consequence = '发布后任何人都能下载，且通常无法彻底删除'
      break
    case 'write-outside-workspace': {
      const name = fileName('文件')
      headline = `修改项目之外的文件「${name}」`
      consequence = '这个文件不属于当前项目，改错了可能影响其他应用或你的个人文档'
      facts = chipsOf(fileFacts)
      location = fileFacts.location
      break
    }
    case 'write-invalid-path':
      headline = '修改一个无法提前确定位置的文件'
      consequence = '助手给出的路径含有动态内容，执行前无法确认会写到哪里'
      location = '位置无法确定'
      break
    case 'cd-outside-workspace': {
      const name = fileName('文件夹')
      headline = `这条命令会作用于项目之外的文件夹「${name}」`
      consequence = '后续命令会在那个文件夹生效，影响范围超出本项目'
      facts = chipsOf(fileFacts)
      location = fileFacts.location
      break
    }
    case 'cd-dynamic-target':
      headline = '这条命令会先进入一个无法提前确定位置的文件夹'
      consequence = '文件夹位置在执行时才计算出来，系统无法预先检查影响范围'
      location = '位置无法确定'
      break
    case 'command-unparseable':
      headline = '执行一条系统无法预先分析的命令'
      consequence = '命令太复杂或太长，无法确认它会不会改动文件，需要你判断'
      break
    case 'command-dynamic-redirect':
      headline = '把结果保存到一个无法提前确定位置的文件'
      consequence = '文件名是在执行时才计算出来的，系统无法预先检查它会不会覆盖重要文件'
      location = '位置无法确定'
      break
    case 'command-mutating':
      headline = intent ?? `执行会修改文件或系统状态的命令「${head}」`
      consequence = '该命令超出了只读范围，具体影响见下方命令内容'
      break
    case 'command-unknown':
      headline = intent ?? `运行程序「${head}」`
      consequence = '这不是常见的只读命令，具体影响取决于它做什么，见下方命令内容'
      break
    case 'command-external-write':
      headline = intent ?? `运行外部程序并带有写入或执行参数「${head}」`
      consequence = '该程序会修改文件或执行其他程序'
      break
    case 'command-dynamic-invocation':
      headline = '动态拼接并执行一段命令'
      consequence = '命令内容在执行前无法确定，相当于把判断权完全交给助手'
      break
    case 'command-env-assignment':
      headline = '修改命令运行环境的配置'
      consequence = '会影响之后所有命令的运行方式，且改动在对话里不容易被发现'
      break
    case 'command-restricted-syntax':
      headline = '这条命令的写法系统无法预先分析'
      consequence = '它具体会做什么需要你看一眼下方的命令内容'
      break
    case 'command-high-risk-shape':
      headline = '执行一段内嵌脚本或复合命令'
      consequence = '这类命令实际做什么藏在参数里，需要你看一眼命令内容'
      break
    case 'missing-command':
      headline = '执行一个未说明内容的操作'
      consequence = '助手没有说明要执行什么，无法展示具体内容'
      break
    case 'unknown-tool-readonly':
      headline = `使用附加工具「${input.toolName}」读取信息`
      consequence = '这个工具不是内置功能，系统只能确认它在读取信息，无法确认更多'
      break
    case 'unknown-tool-opaque':
      headline = `使用附加工具「${input.toolName}」执行操作`
      consequence = '这个工具不是内置功能，系统无法判断它会做什么'
      break
    case 'memory-rules-write':
      headline = '修改全局用户规则（对所有项目生效）'
      consequence = '这段规则会写进 AGENTS.md，影响此后所有项目的每一次会话；属于长期行为约束，需要你逐次确认'
      break
    case 'browser-write': {
      const browser = input.browser
      const action = browser?.toolName === 'browser_type' ? '输入文字' : '点击操作'
      const element = browser?.elementLabel ? `，目标是${browser.elementLabel}` : ''
      headline = `在「${browser?.domain ?? '当前网页'}」上${action}${element}`
      consequence = '操作使用你已登录的账号身份，可能真实发出消息、提交表单或修改数据。允许后本次会话内同站点操作不再询问'
      if (browser?.elementLabel) facts = [browser.elementLabel]
      break
    }
    case 'browser-write-sensitive': {
      const browser = input.browser
      const action =
        browser?.toolName === 'browser_type' ? '输入文字' : browser?.toolName === 'browser_navigate' ? '打开网页' : '点击操作'
      const element = browser?.elementLabel ? `，目标是${browser.elementLabel}` : ''
      headline = `在${browser?.sensitiveCategory ?? '敏感'}类网站「${browser?.domain ?? ''}」上${action}${element}`
      consequence = '这类网站的操作直接关联资金或对外发布，确认前请留意操作目标。允许后本次会话内同站点操作不再询问'
      if (browser?.elementLabel) facts = [browser.elementLabel]
      break
    }
    case 'browser-consequential': {
      const browser = input.browser
      const action = browser?.toolName === 'browser_type' ? '输入文字' : '点击操作'
      const element = browser?.elementLabel ? `，目标是${browser.elementLabel}` : ''
      headline = `在「${browser?.domain ?? '当前网页'}」上${action}${element}`
      consequence = `「${browser?.consequential?.label ?? '该操作'}」类动作执行后不可逆或会对外产生后果，每次操作都需要你确认`
      if (browser?.elementLabel) facts = [browser.elementLabel]
      break
    }
    case 'browser-navigate': {
      const browser = input.browser
      headline = `在浏览器面板中打开「${browser?.domain ?? '网页'}」`
      consequence = '打开网页会以其登录态访问该站点，有些链接打开即触发服务端操作。允许后本次会话内同站点操作不再询问'
      break
    }
    case 'mcp-write-untrusted': {
      const { server, tool } = splitMcpToolName(input.toolName)
      headline = `调用外部服务器「${server}」的「${tool}」操作`
      consequence = '该服务器未被标记为信任且操作不是只读，具体影响取决于服务器行为；信任的服务器非只读操作会自动放行'
      if (server) facts = [`${server} / ${tool}`]
      break
    }
    case 'mcp-destructive': {
      const { server, tool } = splitMcpToolName(input.toolName)
      headline = `调用外部服务器「${server}」的「${tool}」操作`
      consequence = '服务器声明该操作可能造成删除或不可逆后果，每次都需要你确认，信任标记不豁免'
      if (server) facts = [`${server} / ${tool}`]
      break
    }
    case 'shell-generic':
    default:
      headline = intent ?? `运行系统命令「${head}」`
      consequence = '该命令需要你的确认才能执行'
      break
  }

  return {
    category: code,
    headline,
    consequence,
    categoryLabel,
    facts,
    location,
    // 类别规则之外兜底：请求一旦涉及敏感文件（哪怕类别本身是附加工具），
    // 白名单对它本就无效，"总是允许"按钮是无效承诺，不显示。
    noAlwaysAllow: NO_ALWAYS_ALLOW.has(code) || input.paths.some((p) => p.sensitive)
  }
}
