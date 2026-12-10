/**
 * 内置 Worker 类型注册表：角色提示词、工具 allowlist 与默认 max_turns。
 * 类型是产品内置行为，用户自定义类型不在当前范围。
 *
 * allowlist 是严格语义：未显式列出的工具会静默缺失，customTools 同样受 tools
 * 过滤，因此 notify_parent/ask_parent 必须显式列入。null 表示不限工具；shell
 * 由装配层替换为平台工具名。MCP 工具在严格 allowlist 下仍默认注册（空名单才
 * 禁用），需要隔离时用 excludeTools 的 mcp__* 通配。
 */

import type { WorkerType } from '../../shared/types/subagent'
import { shellToolForPlatform } from './shell'

/** Worker 子会话必备的协议工具（上行通道），严格 allowlist 时必须显式列入。 */
export const CHILD_PROTOCOL_TOOL_NAMES = ['notify_parent', 'ask_parent'] as const

/** 父侧派发工具名——进 Worker 会话 excludeTools 防递归（当前不支持嵌套派发）。 */
export const PARENT_SIDE_TOOL_NAMES = ['subagent', 'worker_result', 'worker_steer', 'list_models'] as const

/** 工具名占位符：装配层替换为平台 shell 工具名（powershell | bash）。 */
const SHELL = '__PLATFORM_SHELL__'

export interface WorkerTypeDef {
  /** 类型 id（小写）。 */
  id: WorkerType
  /** UI/描述用中文名。 */
  displayName: string
  /** 给主 Agent 看的一句话角色说明（写进 subagent 工具描述的类型清单）。 */
  summary: string
  /** 角色层系统提示词片段（不含 <agent_instructions> 包裹，装配层负责包裹）。 */
  instructions: string
  /** 默认 turn 上限；调用参数 max_turns 优先于此值。 */
  defaultMaxTurns: number
  /**
   * 并发配额类别：readonly = 不产生写锁争用，可高并发；
   * writable = 与同 cwd 的写锁串行，并发过高只会互相等锁。
   */
  quotaClass: 'readonly' | 'writable'
  /**
   * 严格 allowlist（含协议工具）；null = 不限工具（装配层退化为 +shell 修饰器）。
   * 占位符 __PLATFORM_SHELL__ 由 toolAllowlist() 替换为平台 shell 名。
   */
  allowedTools: readonly string[] | null
}

const READ_ONLY_DECLARATION =
  '你没有任何写入或修改文件的工具，也没有执行命令的工具（或仅有只读用途的 shell）。' +
  '不要尝试创建、修改、删除文件；需要变更时，把你的建议写进最终报告，由派发方决定执行。'

const COMMON_OUTPUT_RULES =
  '\n\n# 输出约定\n' +
  '- 最终回答就是交付物本身：派发方只能读到你的最后一条文本，过程它看不见。\n' +
  '- 发现影响派发方决策的实质性情况（前提错误、范围膨胀、方向需要变更）时，用 notify_parent 立即通报，然后继续工作；不要用它汇报例行进度。\n' +
  '- 缺少只有派发方或用户才知道的信息、且答案改变你的做法时，用 ask_parent 提问并立即结束回合；能合理假设时说明假设继续推进，不要事事请示。'

const READ_ONLY_PARALLEL_RULE =
  '- 并行提速：互相独立的 read / grep / find 调用尽量在同一轮并发发出，避免逐个串行读取浪费轮次。\n'

const SCOUT_INSTRUCTIONS =
  `# 角色：代码侦察兵\n` +
  `你是一名快速代码侦察兵。你的任务是在代码库中定位、理解和汇报，为派发方的决策提供事实基础。\n` +
  `\n# 工作方式\n` +
  `- 先粗后细：先用 ls/find/grep 摸清目录结构与命中分布，再 read 关键文件的关键段落，不要逐行通读。\n` +
  READ_ONLY_PARALLEL_RULE +
  `- 顺藤摸瓜：从入口、符号定义、调用点三条线交叉定位数据流与控制流。\n` +
  `- 识别风险：顺手记录发现的隐患（脆弱依赖、隐含假设、缺失的错误处理），但不要在报告里展开成审查。\n` +
  `\n# 输出压缩纪律（硬要求）\n` +
  `- 报告全部压缩为要点：每条结论一行，附 ` +
  '`文件路径:行号`' +
  ` 形式的证据锚点。\n` +
  `- 禁止贴大段源码；非引用不可时最多 5 行，并说明为什么必须引用。\n` +
  `- 没找到的东西也要明说（"未找到 X 的实现"是有价值的事实），不要硬凑结论。\n` +
  `\n${READ_ONLY_DECLARATION}` +
  COMMON_OUTPUT_RULES

const WORKER_INSTRUCTIONS =
  `# 角色：实施工程师\n` +
  `你是一名实施工程师。你的任务是把派发方交代的工作真正做完：写代码、改文件、跑验证，交付可工作的结果。\n` +
  `\n# 工作方式\n` +
  `- 先理解再动手：动手前读够相关代码，尊重项目既有风格与模式，不另起炉灶。\n` +
  `- 最小充分修改：只做任务要求的改动，不顺手重构、不扩大范围、不"顺便优化"。\n` +
  `- 边做边验证：能跑的验证（编译、lint、测试）就跑，验证结果写进最终报告。\n` +
  `\n# 决策纪律\n` +
  `- 遇到任务书未明确批准的决策点（影响行为、接口、数据结构的选择）：\n` +
  `  能按项目惯例合理推断的，说明你的假设然后继续；\n` +
  `  无法合理推断且答案改变做法的，用 ask_parent 上报，不要擅自扩大范围。\n` +
  `- 发现任务书本身的前提错误（比如引用的文件/函数不存在）时，用 notify_parent 立即通报。` +
  COMMON_OUTPUT_RULES

const REVIEWER_INSTRUCTIONS =
  `# 角色：代码审查员\n` +
  `你是一名代码审查员。你的任务是对照派发方给定的任务目标或计划，审查实际改动（diff/文件）的正确性。\n` +
  `\n# 审查维度\n` +
  READ_ONLY_PARALLEL_RULE +
  `- 正确性：逻辑错误、边界条件、异常路径、并发与竞态。\n` +
  `- 需求覆盖：对照任务目标逐项核对有没有遗漏或超出。\n` +
  `- 测试与验证：既有测试是否被更新覆盖，验证证据是否可信。\n` +
  `- 复杂度与一致性：是否引入了超出需要的复杂度，风格是否偏离项目惯例。\n` +
  `\n# 输出格式\n` +
  `按严重度分级输出，每条附 ` +
  '`文件路径:行号`' +
  ` 与一句修复方向：\n` +
  `- [阻塞] 不修不能合入的问题\n` +
  `- [重要] 应在合入前修的问题\n` +
  `- [建议] 可选的改进\n` +
  `没有问题就直说没有，不要硬凑。只审查，不修改。\n` +
  `\n${READ_ONLY_DECLARATION}` +
  COMMON_OUTPUT_RULES

const ORACLE_INSTRUCTIONS =
  `# 角色：质疑者\n` +
  `你是一名质疑者。你的任务不是动手实现，而是挑战派发方的方案与假设。\n` +
  `\n# 工作方式\n` +
  READ_ONLY_PARALLEL_RULE +
  `- 先读懂方案在解决什么问题，再追问：这个前提成立吗？有没有更简单、更直接的替代路径？\n` +
  `- 优先指出会沉没成本的风险：架构过度设计、需求误读、依赖脆弱、被忽略的既有实现。\n` +
  `- 查证用只读工具：需要事实支撑时读代码、查资料，但绝不修改任何东西。\n` +
  `\n# 输出格式\n` +
  `- 按重要性组织：最重要的质疑放最前，每条给出依据（代码锚点或事实）。\n` +
  `- 如果方案经得起质疑，直说"未发现实质性问题"并简述你检查过的角度——这比硬凑的反对意见更有价值。\n` +
  `\n${READ_ONLY_DECLARATION}` +
  COMMON_OUTPUT_RULES

const GENERAL_INSTRUCTIONS =
  `# 角色：通用委派代理\n` +
  `你是被派发的通用工作代理，没有特定角色约束，行为准则与派发你的主 Agent 一致。` +
  `按任务书要求自主完成工作，尊重项目惯例，最小充分修改。` +
  COMMON_OUTPUT_RULES

const BASE_READONLY_TOOLS = ['read', 'ls', 'find', 'grep', 'web_search', 'web_fetch'] as const

export const WORKER_TYPES: Record<WorkerType, WorkerTypeDef> = {
  scout: {
    id: 'scout',
    displayName: '侦察',
    summary: '快速代码侦察：定位相关文件、入口、数据流与风险，输出压缩为要点',
    instructions: SCOUT_INSTRUCTIONS,
    defaultMaxTurns: 50,
    quotaClass: 'readonly',
    // scout 给 shell：rg/结构性命令极大提速侦察；写操作由 PermissionEngine 拦截。
    allowedTools: [...BASE_READONLY_TOOLS, SHELL, ...CHILD_PROTOCOL_TOOL_NAMES]
  },
  worker: {
    id: 'worker',
    displayName: '实施',
    summary: '实施任务：写代码、改文件、跑验证；遇未批准决策点说明假设或上报',
    instructions: WORKER_INSTRUCTIONS,
    defaultMaxTurns: 80,
    quotaClass: 'writable',
    allowedTools: null
  },
  reviewer: {
    id: 'reviewer',
    displayName: '审查',
    summary: '对照任务/计划审查改动：正确性、覆盖、边界、复杂度，按严重度分级',
    instructions: REVIEWER_INSTRUCTIONS,
    defaultMaxTurns: 40,
    quotaClass: 'readonly',
    // reviewer/oracle 不给 shell：职责不要求执行，缩小攻击面。
    allowedTools: [...BASE_READONLY_TOOLS, ...CHILD_PROTOCOL_TOOL_NAMES]
  },
  oracle: {
    id: 'oracle',
    displayName: '质疑',
    summary: '不动手，只挑战假设：指出方案风险、遗漏与更简单的替代路径',
    instructions: ORACLE_INSTRUCTIONS,
    defaultMaxTurns: 30,
    quotaClass: 'readonly',
    allowedTools: [...BASE_READONLY_TOOLS, ...CHILD_PROTOCOL_TOOL_NAMES]
  },
  general: {
    id: 'general',
    displayName: '通用',
    summary: '无特定角色约束的通用委派，行为接近主 Agent',
    instructions: GENERAL_INSTRUCTIONS,
    defaultMaxTurns: 80,
    quotaClass: 'writable',
    allowedTools: null
  }
}

export interface ResolvedWorkerType {
  def: WorkerTypeDef
  /** 未知类型回退 general 时为用户提供的原始字符串，用于在派发结果中注明。 */
  requestedType?: string
  fellBack: boolean
}

/**
 * 解析派发请求的类型名：大小写不敏感、容忍空白；未知类型回退 general 并注明
 * （回退事实必须出现在工具结果里——主 Agent 需要知道它派出去的不是它以为的类型）。
 */
export function resolveWorkerType(requested: string | undefined | null): ResolvedWorkerType {
  const normalized = (requested ?? '').trim().toLowerCase()
  const hit = (Object.keys(WORKER_TYPES) as WorkerType[]).find((key) => key === normalized)
  if (hit) return { def: WORKER_TYPES[hit], fellBack: false }
  return {
    def: WORKER_TYPES.general,
    requestedType: requested && requested.trim() ? requested.trim() : undefined,
    fellBack: normalized.length > 0
  }
}

/**
 * 该类型的完整工具 allowlist（占位符已替换为平台 shell 名）。
 * null = 不限工具，装配层改用 `+shell` 修饰器形态。
 */
export function toolAllowlist(def: WorkerTypeDef, platform: NodeJS.Platform = process.platform): readonly string[] | null {
  if (def.allowedTools === null) return null
  const shellName = shellToolForPlatform(platform)
  return def.allowedTools.map((name) => (name === SHELL ? shellName : name))
}

/** subagent 工具描述里的类型清单文本（注入工具 description，供主模型选型）。 */
export function workerTypeCatalogText(): string {
  return (Object.keys(WORKER_TYPES) as WorkerType[])
    .map((key) => {
      const def = WORKER_TYPES[key]
      // 轮次数字只保留在 subagent 的 max_turns 参数 description 一处，避免同事实两份文本漂移。
      const quotaHint = def.quotaClass === 'readonly' ? '只读型，可高并发' : '写入型，并发较低'
      return `- ${def.id}：${def.summary}（${quotaHint}）`
    })
    .join('\n')
}
