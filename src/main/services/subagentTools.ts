/**
 * Worker 协议工具定义工厂：父侧 subagent/worker_result/worker_steer/list_models，
 * 子侧 notify_parent/ask_parent。execute 只转发给 SubagentService，本文件
 * 仅包含 schema、文案与结果格式化。
 *
 * 新增 Worker 工具时必须同步登记 permissionPolicy 的 BUILTIN_TOOL_EFFECTS，
 * 否则 auto 模式会逐次弹出审批。
 */

import type {
  ForegroundOutcome,
  SpawnOutcome,
  SpawnWorkerParams
} from './SubagentService'
import {
  renderBudgetExhaustedAffordance,
  renderOutcomeBody,
  renderQuestionAffordance,
  UPDATE_MESSAGE_MAX_LENGTH
} from './subagentNotification'
import { workerTypeCatalogText } from './subagentTypes'

// new Function 逃逸 bundler 静态解析，运行时再由 Node 解析 pi/typebox；
// 与 webSearchTool / imageGenTool / AgentSessionService.getPi() 同一模式。
const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

/** pi ToolDefinition 的最小形状（运行时装配，TS 侧只作约束）。 */
type ToolDefinitionLike = unknown

/** 工具结果的最小构造（pi AgentToolResult 契约：details 必填，可为 undefined）。 */
interface ToolResultLike {
  content: Array<{ type: 'text'; text: string }>
  details: unknown
  isError?: boolean
}

function textResult(text: string, details?: unknown, isError?: boolean): ToolResultLike {
  return {
    content: [{ type: 'text', text }],
    details,
    ...(isError ? { isError: true } : {})
  }
}

// 委托接口

/** 父侧工具的服务委托；集成层按父会话 sessionId 绑定实例。 */
export interface ParentWorkerToolDelegate {
  /** 派发/续跑登记（sync）；错误文本在 outcome.error。 */
  spawn: (params: Omit<SpawnWorkerParams, 'parentSessionId'>) => SpawnOutcome
  /** 前台收集：等待终结并返回结局。 */
  waitForResult: (workerId: string, signal?: AbortSignal) => Promise<ForegroundOutcome | undefined>
  /** worker_result 后端；record 供 details 嵌入模型等元数据（冻结卡片跨重启恢复用）。 */
  getResult: (workerId: string) => { text: string; record?: { model?: { providerId: string; modelId: string; name?: string } } }
  /** worker_steer 后端。 */
  steer: (workerId: string, message: string) => Promise<{ ok: boolean; text: string }>
  /** list_models 后端：装配该父会话视角的可用模型清单文本。 */
  listModels: (params: { provider?: string; search?: string }) => string
}

/** 子侧工具的回调绑定（SubagentService 按 worker 绑定后传入装配层）。 */
export interface ChildWorkerToolCallbacks {
  recordQuestion: (question: string) => void
  announceUpdate: (message: string) => void
}

// 参数类型

interface SubagentParams {
  worker_type?: string
  prompt: string
  description?: string
  model?: string
  max_turns?: number
  run_in_background?: boolean
  resume?: string
}

// 父侧工具工厂

/** 构造注入父会话的三个 Worker 工具（subagent / worker_result / worker_steer）。 */
export async function createParentWorkerTools(delegate: ParentWorkerToolDelegate): Promise<ToolDefinitionLike[]> {
  const { defineTool } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>('@earendil-works/pi-coding-agent')
  // typebox 辩护见 webSearchTool.ts。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Type } = await importEsm<{ Type: any }>('typebox')

  const subagentTool = defineTool({
    name: 'subagent',
    label: 'Subagent',
    promptSnippet: '派发子 Agent（Worker）在隔离上下文中执行侦察/实施/审查/质疑类任务',
    description:
      `派发一个子 Agent（Worker）在独立的上下文窗口中执行任务。Worker 看不到本次对话的历史，` +
      `所以任务书（prompt）必须写足背景：目标、相关文件路径、约束、验收标准。\n\n` +
      `可用的 Worker 类型：\n${workerTypeCatalogText()}\n\n` +
      `何时该用：\n` +
      `- 侦察/审查类辅助工作：隔离工具输出，避免污染主会话上下文\n` +
      `- 可并行的独立子任务：用 run_in_background 同时派发多个\n` +
      `- 需要不同行为准则的工作：审查要只读、侦察要压缩输出\n\n` +
      `前台（默认）：等待 Worker 完成，结果直接作为工具结果返回。` +
      `后台（run_in_background: true）：立即返回 worker_id，完成时会收到 <worker-notification> 通知，` +
      `届时用 worker_result 收集完整结果并整合进你的回答——不要派发后遗忘。\n` +
      `续跑（resume: worker_id）：携带新 prompt 继续既有 Worker 会话，上下文完整保留；` +
      `Worker 提问挂起时用此方式作答。`,
    promptGuidelines: [
      'Use subagent for codebase reconnaissance, independent review, or parallelizable subtasks — it keeps their tool output out of your own context.',
      'Write self-contained prompts: the Worker cannot see this conversation. Include goal, relevant file paths, constraints, and acceptance criteria.',
      'Use run_in_background: true for parallel work you do not need immediately; you will be notified on completion.',
      'description 用 2-8 个汉字概括任务（如"审查认证模块"、"侦察存储层"），它会显示在用户的 Worker 卡片上。',
      'When a background Worker completes, read its notification, collect the full result with worker_result, and integrate it into your answer — never spawn and forget.'
    ],
    parameters: Type.Object({
      worker_type: Type.String({
        description: 'Worker 类型：scout / worker / reviewer / oracle / general。未知类型回退 general 并在结果中注明。'
      }),
      prompt: Type.String({
        description: '任务书：作为 Worker 的第一条用户消息。必须写足背景（目标、文件路径、约束、验收标准）——Worker 看不到本次对话。'
      }),
      description: Type.Optional(
        Type.String({
          description: '中文短标题，2-8 个汉字概括任务（如"审查认证模块"、"侦察存储层"），UI 展示用；缺省取任务书开头。'
        })
      ),
      model: Type.Optional(
        Type.String({
          description: '完整模型 ID 覆盖（如 "provider/model-id"）；缺省继承当前会话模型。程序内委派，不做模糊匹配；用 list_models 查询准确 ID。'
        })
      ),
      max_turns: Type.Optional(
        Type.Number({
          description: 'turn 硬上限，0 为不限；缺省按类型（scout 50 / oracle 30 / reviewer 40 / worker 80 / general 80）。',
          minimum: 0
        })
      ),
      run_in_background: Type.Optional(
        Type.Boolean({
          description: 'true 后台运行：立即返回 worker_id，完成时收通知；false（默认）前台等待结果直接返回。'
        })
      ),
      resume: Type.Optional(
        Type.String({
          description: '填入 worker_id 进入续跑模式：携带新 prompt 继续该 Worker 的既有会话（上下文完整保留）。'
        })
      )
    }),
    async execute(
      toolCallId: string,
      params: SubagentParams,
      signal: AbortSignal | undefined
    ): Promise<ToolResultLike> {
      if (!params.prompt || !params.prompt.trim()) {
        return textResult('prompt 不能为空：任务书是 Worker 的唯一输入。', undefined, true)
      }
      if (!params.resume && (!params.worker_type || !params.worker_type.trim())) {
        return textResult('worker_type 必填：scout / worker / reviewer / oracle / general。', undefined, true)
      }

      const outcome = delegate.spawn({
        workerType: params.worker_type ?? 'general',
        prompt: params.prompt,
        description: params.description,
        modelId: params.model,
        maxTurns: params.max_turns,
        runInBackground: params.run_in_background,
        resumeWorkerId: params.resume,
        signal,
        toolCallId
      })

      if (outcome.error || !outcome.workerId) {
        return textResult(outcome.error ?? '派发失败：未知原因', { notes: outcome.notes }, true)
      }

      const isResume = !!params.resume
      const notesPrefix = outcome.notes.length ? outcome.notes.join('\n') + '\n\n' : ''

      // ---- 后台：立即返回启动确认 ----
      if (params.run_in_background === true) {
        const queued = outcome.status === 'queued'
        const headline = isResume
          ? queued
            ? 'Worker 续跑已排队（等待并发空位）。'
            : 'Worker 已在后台续跑。'
          : queued
            ? 'Worker 已排队（等待并发空位）。'
            : 'Worker 已在后台启动。'
        return textResult(
          notesPrefix +
            `${headline}\n` +
            `Worker ID: ${outcome.workerId}\n\n` +
            `完成时会收到 <worker-notification> 通知；届时用 worker_result 收集完整结果并整合进你的回答。\n` +
            `需要纠正方向时用 worker_steer（worker_id: "${outcome.workerId}"）。不要重复派发相同任务。`,
          { workerId: outcome.workerId, status: outcome.status, background: true }
        )
      }

      // ---- 前台：等待收集 ----
      const result = await delegate.waitForResult(outcome.workerId, signal)
      if (!result) {
        return textResult(`${notesPrefix}Worker ${outcome.workerId} 在等待期间从注册表消失（父会话可能被销毁）。`, undefined, true)
      }
      return textResult(notesPrefix + formatForegroundOutcome(result), {
        workerId: result.workerId,
        status: result.status,
        toolUses: result.toolUses,
        tokensTotal: result.tokensTotal,
        durationMs: result.durationMs,
        // details 随父会话 transcript 持久化：跨重启后冻结卡片经此恢复模型展示，
        // 无需扫描 worker 会话文件。装配失败（undefined）自然缺省。
        model: result.model,
        // 轮次预算同通道持久化：↻used/max 统计段在冻结卡片上与工具数/token 同级恢复。
        turns: result.turnBudget?.used,
        maxTurns: result.turnBudget?.maxTurns
      })
    }
  })

  const workerResultTool = defineTool({
    name: 'worker_result',
    label: 'Worker Result',
    promptSnippet: '查询后台 Worker 的状态与完整结果',
    description:
      '查询 Worker 的状态与结果全文。后台 Worker 完成后经通知获知 worker_id，用此工具收集完整结果。' +
      '前台 Worker 的结果已在 subagent 工具返回中给出，无需再查。结果全文硬上限 20KB，超出尾部截断。',
    parameters: Type.Object({
      worker_id: Type.String({ description: 'Worker ID（wk- 开头）' })
    }),
    execute: (
      _toolCallId: string,
      params: { worker_id: string }
    ): Promise<ToolResultLike> => {
      const { text, record } = delegate.getResult(params.worker_id)
      return Promise.resolve(textResult(text, { workerId: params.worker_id, model: record?.model }))
    }
  })

  const workerSteerTool = defineTool({
    name: 'worker_steer',
    label: 'Worker Steer',
    promptSnippet: '向运行中的 Worker 注入转向消息',
    description:
      '向运行中的 Worker 注入一条转向消息，在它当前工具执行完的回合边界生效（不打断进行中的工具调用）。' +
      '用于纠正方向、补充信息或收窄范围。对已终结的 Worker 无效——那种情况用 subagent 的 resume 续跑。',
    parameters: Type.Object({
      worker_id: Type.String({ description: 'Worker ID（wk- 开头）' }),
      message: Type.String({ description: '转向消息内容' })
    }),
    execute: async (
      _toolCallId: string,
      params: { worker_id: string; message: string }
    ): Promise<ToolResultLike> => {
      const result = await delegate.steer(params.worker_id, params.message)
      return textResult(result.text, { workerId: params.worker_id }, !result.ok)
    }
  })

  const listModelsTool = defineTool({
    name: 'list_models',
    label: 'List Models',
    promptSnippet: '查询可派发模型：当前模型、活跃供应商兄弟模型、收藏与最近使用',
    description:
      '查询当前可用于 subagent model 参数的完整模型 ID（"provider/model-id" 形式）。只列已启用且已配置凭证的模型。' +
      '无参：当前模型 + 活跃供应商的兄弟模型 + 收藏/最近使用 + 其余供应商计数；' +
      'provider 参数：展开单个供应商；search 参数：按关键词检索。',
    parameters: Type.Object({
      provider: Type.Optional(
        Type.String({ description: '供应商 id（如 "anthropic"），列出该供应商全部可用模型。' })
      ),
      search: Type.Optional(
        Type.String({ description: '关键词子串匹配（模型 id 或名称），返回最多 20 条。' })
      )
    }),
    execute: (
      _toolCallId: string,
      params: { provider?: string; search?: string }
    ): Promise<ToolResultLike> => {
      return Promise.resolve(textResult(delegate.listModels(params)))
    }
  })

  return [subagentTool, workerResultTool, workerSteerTool, listModelsTool]
}

/** 前台收集结果的文本格式化。 */
function formatForegroundOutcome(outcome: ForegroundOutcome): string {
  const statsParts = [`${outcome.toolUses} 次工具调用`]
  if (outcome.tokensTotal > 0) statsParts.push(`${formatTokens(outcome.tokensTotal)} tokens`)
  statsParts.push(formatDuration(outcome.durationMs))

  if (outcome.status === 'error') {
    // 失败 run 没有结果文本，这个返回是唯一载体：transcript 指针从这里走；
    // 问题指引不适用——失败的 run 不欠回答。
    const transcriptLine = outcome.outputFile ? `\n完整过程记录：${outcome.outputFile}` : ''
    return `Worker 执行失败：${outcome.error ?? '未知错误'}\nWorker ID: ${outcome.workerId}${transcriptLine}`
  }

  const statusNote =
    outcome.status === 'aborted'
      ? '（已中止——turn 预算耗尽，已整理阶段性结果，输出可能不完整）'
      : outcome.status === 'stopped'
        ? '（已停止）'
        : outcome.turnBudget?.phase === 'warned'
          ? '（收到预算警告后在预算内自然收尾）'
          : ''
  const body = renderOutcomeBody({
    status: outcome.status,
    result: outcome.result,
    error: outcome.error,
    stoppedWhileQueued: false
  })
  const addenda =
    renderQuestionAffordance(outcome.workerId, outcome.pendingQuestion, outcome.resumeRefusal) +
    renderBudgetExhaustedAffordance(
      outcome.workerId,
      outcome.status,
      outcome.turnBudget,
      outcome.pendingQuestion,
      outcome.resumeRefusal
    )
  return (
    `Worker 完成${statusNote}（${statsParts.join('，')}）。\n` +
    `Worker ID: ${outcome.workerId}\n\n` +
    body +
    addenda
  )
}

function formatTokens(tokens: number): string {
  return tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens)
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m${Math.round(seconds - minutes * 60)}s`
}

// 子侧工具工厂

const NOTIFY_RESULT_TEXT =
  '通报已发送给派发方。继续完成你的工作；如果派发方需要纠正方向，它会通过转向消息告诉你。'

const ASK_RESULT_TEXT =
  '问题已记录给派发方。现在就结束你的回合——派发方会通过续跑来回答你，你将在上下文完整保留的情况下继续。'

/** 构造注入 Worker 子会话的两个协议工具（notify_parent / ask_parent）。 */
export async function createChildWorkerTools(callbacks: ChildWorkerToolCallbacks): Promise<ToolDefinitionLike[]> {
  const { defineTool } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>('@earendil-works/pi-coding-agent')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Type } = await importEsm<{ Type: any }>('typebox')

  const notifyParentTool = defineTool({
    name: 'notify_parent',
    label: 'Notify Parent',
    promptSnippet: '向派发方发送单向通报（不暂停工作）',
    description:
      '向派发你的主 Agent 发送一条单向通报，然后继续工作。只用于会改变主 Agent 决策的实质性发现——' +
      '方向变更、前提错误、范围问题——不用于例行进度汇报。它不等回复；主 Agent 如需纠正会转向你。',
    parameters: Type.Object({
      message: Type.String({
        description: '派发方现在就该知道（而不是等你做完才知道）的发现。'
      })
    }),
    execute: (
      _toolCallId: string,
      params: { message: string }
    ): Promise<ToolResultLike> => {
      const truncated = params.message.length > UPDATE_MESSAGE_MAX_LENGTH
      callbacks.announceUpdate(truncated ? params.message.slice(0, UPDATE_MESSAGE_MAX_LENGTH) : params.message)
      const note = truncated ? ` 你的消息超过 ${UPDATE_MESSAGE_MAX_LENGTH} 字符已被截断，下一条写短一些。` : ''
      return Promise.resolve(textResult(NOTIFY_RESULT_TEXT + note))
    }
  })

  const askParentTool = defineTool({
    name: 'ask_parent',
    label: 'Ask Parent',
    promptSnippet: '向派发方提问并结束回合',
    description:
      '向派发你的主 Agent 记录一个问题。当你缺少只有派发方或用户才知道的信息、且答案会改变你的做法时使用；' +
      '否则说明你的假设继续推进。调用后立即结束你的回合——派发方通过续跑来回答你，你将在上下文完整保留的情况下继续。',
    parameters: Type.Object({
      question: Type.String({
        description: '必须得到答案你才能继续的问题。'
      })
    }),
    execute: (
      _toolCallId: string,
      params: { question: string }
    ): Promise<ToolResultLike> => {
      callbacks.recordQuestion(params.question)
      return Promise.resolve(textResult(ASK_RESULT_TEXT))
    }
  })

  return [notifyParentTool, askParentTool]
}
