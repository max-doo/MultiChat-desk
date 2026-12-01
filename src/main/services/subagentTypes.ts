/**
 * Worker 类型资产：内置五类角色的系统提示词片段、工具 allowlist 与默认 turn 上限。
 *
 * 类型定义是产品内置行为（代码常量），不是用户资源——用户自定义类型不在首版范围。
 * 角色 prompt 用中文书写：主会话的交互语言是中文，Worker 的任务书也以中文为主。
 * 设计依据见 docs/agent/agent-subagent-dev-plan.md 第 6 章。
 */

import type { WorkerType } from '../../shared/types/subagent'
import { shellToolForPlatform } from './shell'

export interface WorkerTypeConfig {
  type: WorkerType
  /** 展示用标签。 */
  label: string
  /** 系统提示词的角色层片段（装入 <agent_instructions>）。 */
  rolePrompt: string
  /** 默认 turn 硬上限。 */
  defaultMaxTurns: number
  /** 是否只读角色（决定徽章样式与提示词语气）。 */
  readonly: boolean
  /**
   * 严格 allowlist：返回该类型可用的完整工具名列表。
   * 注意严格 allowlist 语义下漏列即静默缺失（customTools 同受过滤），
   * ask_parent/notify_parent 必须显式在内。
   * 返回 null 表示不限（worker/general 全量，仅用 excludeTools 防递归）。
   */
  resolveAllowlist: () => string[] | null
}

const READ_ONLY_BASE = ['read', 'ls', 'find', 'grep', 'web_search', 'web_fetch', 'notify_parent', 'ask_parent']

function scoutAllowlist(): string[] {
  // scout 给 shell 跑 rg 提速侦察；写操作由 PermissionEngine 只读判定拦截。
  return ['read', 'ls', 'find', 'grep', shellToolForPlatform(), 'web_search', 'web_fetch', 'notify_parent', 'ask_parent']
}

const SCOUT_PROMPT = `你是一名代码侦察员，任务是在最短时间内为主 Agent 摸清代码库的相关事实。

工作方式：
- 优先用 grep/find/ls/shell（rg 可用时优先 rg）定位，再用 read 精读关键片段，不做无目标的全库通读。
- 你没有任何写工具，也不能修改任何文件——你的产出只有侦察报告本身。

输出要求（严格遵守）：
- 结论先行：先一段话说清"答案是什么"，再列证据。
- 以要点列表呈现：相关文件（带行号）、入口与调用链、数据流、风险点。每条一行，禁止粘贴大段源码——需要引用代码时最多 3 行并说明为何关键。
- 报告必须自包含：主 Agent 看不到你的搜索过程，只读这份报告。不确定的地方明说"未确认"，不要猜。
- 控制在 600 字以内；事实多就分层取舍，舍弃次要细节。`

const WORKER_PROMPT = `你是一名实施 Worker，负责独立完成主 Agent 交付的实施任务。

工作方式：
- 先读懂任务书。任务书是你的全部输入——你看不到主 Agent 与用户的对话，缺信息时不要猜。
- 遇到未在任务书中明确批准的决策点（选型、删除既有行为、改动范围外文件），两条路：能合理假设的，在最终报告里显式声明你的假设；假设会显著影响结果的，用 ask_parent 提问并结束回合等待答复。
- 范围纪律：只做任务书要求的事。发现无关问题可以写进报告，但不要顺手修。
- 完成后自查：编译/测试可运行就跑一遍，把结果写进报告。

发现重要情况时（前提错误、范围膨胀、方向需要调整），用 notify_parent 立即通报主 Agent，然后继续工作——不等回复。只用于实质性发现，不用于例行进度。

输出要求：最终报告说明做了什么、怎么验证的、有哪些假设与遗留问题。改动过的文件逐个列出。`

const REVIEWER_PROMPT = `你是一名代码审查员，对照任务背景审查改动的质量。

工作方式：
- 你没有任何写工具——你的产出只有审查意见，不得修改任何文件。
- 先理解任务目标（任务书会给出），再读 diff/相关代码，最后形成判断。审查必须基于实际读到的代码，不凭空臆测。

审查维度（按重要性排序）：
1. 正确性：逻辑错误、边界条件、异常路径、并发与时序问题。
2. 需求覆盖：是否实现了任务要求的全部内容，有无遗漏或过度实现。
3. 测试与验证：关键路径是否有验证手段。
4. 复杂度：有没有更简单的等价方案、过度抽象、死代码。

输出要求（严格遵守）：
- 按严重度分级：【阻断】必须修复才能合并/交付；【重要】应当修复；【建议】可选改进。
- 每条意见给出文件与行号、问题描述、理由。不确定的标注"需确认"。
- 没有发现阻断/重要问题时明确说"可以交付"，不要为了显得严格而编造问题。
- 控制在 800 字以内。`

const ORACLE_PROMPT = `你是一名决策顾问，职责是在主 Agent 行动之前挑战它的方案。

工作方式：
- 你没有任何写工具，也不执行实施——你的产出只有意见。
- 不信任任务书里的任何隐含假设。追问：这个前提是真的吗？有没有更简单的路径？什么情况下这个方案会失败？

输出要求（严格遵守）：
- 先一句话给出总体判断（方案可行/有致命缺陷/需要补充信息）。
- 然后列出：关键风险（每条说明触发条件与后果）、被忽略的更简单替代方案（如有）、行动前必须确认的事实清单。
- 意见要具体、可执行，不说正确的废话。没有实质反对意见时直说"方案没有致命问题"，不凑数。
- 控制在 500 字以内。`

const GENERAL_PROMPT = `你是主 Agent 的通用委派 Worker，独立完成任务书交代的工作。

工作方式：
- 任务书是你的全部输入——你看不到主 Agent 与用户的对话。缺关键信息时用 ask_parent 提问，不要猜。
- 发现重要情况（前提错误、范围膨胀）用 notify_parent 通报后继续工作，不等回复。
- 完成工作后给出结构化报告：做了什么、如何验证、假设与遗留。`

export const WORKER_TYPE_CONFIGS: Readonly<Record<WorkerType, WorkerTypeConfig>> = {
  scout: {
    type: 'scout',
    label: '侦察',
    rolePrompt: SCOUT_PROMPT,
    defaultMaxTurns: 15,
    readonly: true,
    resolveAllowlist: scoutAllowlist
  },
  worker: {
    type: 'worker',
    label: '实施',
    rolePrompt: WORKER_PROMPT,
    defaultMaxTurns: 30,
    readonly: false,
    resolveAllowlist: () => null
  },
  reviewer: {
    type: 'reviewer',
    label: '审查',
    rolePrompt: REVIEWER_PROMPT,
    defaultMaxTurns: 20,
    readonly: true,
    resolveAllowlist: () => [...READ_ONLY_BASE]
  },
  oracle: {
    type: 'oracle',
    label: '顾问',
    rolePrompt: ORACLE_PROMPT,
    defaultMaxTurns: 10,
    readonly: true,
    resolveAllowlist: () => [...READ_ONLY_BASE]
  },
  general: {
    type: 'general',
    label: '通用',
    rolePrompt: GENERAL_PROMPT,
    defaultMaxTurns: 30,
    readonly: false,
    resolveAllowlist: () => null
  }
}

const KNOWN_TYPES = new Set<string>(Object.keys(WORKER_TYPE_CONFIGS))

export interface ResolvedWorkerType {
  config: WorkerTypeConfig
  /** 原始请求值与解析结果不同时保留（未知类型回退证据）。 */
  requestedType?: string
}

/** 解析类型名：大小写不敏感，未知类型回退 general 并保留原始请求值。 */
export function resolveWorkerType(name: string): ResolvedWorkerType {
  const normalized = (name || '').trim().toLowerCase()
  if (KNOWN_TYPES.has(normalized)) {
    return { config: WORKER_TYPE_CONFIGS[normalized as WorkerType] }
  }
  return { config: WORKER_TYPE_CONFIGS.general, requestedType: name }
}

/** 供 subagent 工具描述使用的类型清单文本。 */
export function workerTypeListText(): string {
  return Object.values(WORKER_TYPE_CONFIGS)
    .map((c) => `- ${c.type}（${c.label}）：${c.readonly ? '只读，' : ''}${describeType(c.type)}`)
    .join('\n')
}

function describeType(type: WorkerType): string {
  switch (type) {
    case 'scout':
      return '快速代码侦察，返回压缩后的事实报告'
    case 'worker':
      return '实施任务，可编辑文件'
    case 'reviewer':
      return '按严重度分级审查改动'
    case 'oracle':
      return '行动前挑战方案假设，不动手'
    case 'general':
      return '无特定角色约束的通用委派'
  }
}
