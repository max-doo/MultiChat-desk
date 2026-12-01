/**
 * subagentTools.ts — Worker 系统的五个工具定义。
 *
 * 父侧（装入父会话 customTools）：subagent / worker_result / worker_steer。
 * 子侧（装入 Worker 会话 customTools）：notify_parent / ask_parent。
 *
 * 工具 execute 只做参数校验与转发，业务逻辑全部委托注入的接口——
 * 由集成层把接口绑定到 SubagentService 单例。
 *
 * 模块形态与 imageGenTool 一致：pi 是 ESM，主进程产物是 CJS，
 * 经 new Function 逃逸 bundler 静态解析，运行时再由 Node 解析；typebox 同理。
 */

import { workerTypeListText } from './subagentTypes'

// new Function 逃逸 bundler 静态解析，与 imageGenTool / AgentSessionService.getPi() 同一模式。
const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

export interface WorkerToolResult {
  ok: boolean
  text: string
}

/** 父侧工具的执行委托（集成层绑定 SubagentService）。 */
export interface SubagentToolDelegate {
  spawnForeground(params: {
    parentSessionId: string
    workerType: string
    prompt: string
    description?: string
    modelId?: string
    maxTurns?: number
  }): Promise<WorkerToolResult>
  spawnBackground(params: {
    parentSessionId: string
    workerType: string
    prompt: string
    description?: string
    modelId?: string
    maxTurns?: number
  }): WorkerToolResult
  resume(params: { workerId: string; prompt: string; inBackground: boolean }): Promise<WorkerToolResult>
  getResult(workerId: string): WorkerToolResult
  steer(workerId: string, message: string): Promise<WorkerToolResult>
}

interface TextContent {
  type: 'text'
  text: string
}

function textResult(text: string): { content: TextContent[]; details: undefined } {
  return { content: [{ type: 'text', text }], details: undefined }
}

/**
 * 创建父会话侧的三个工具。按父会话创建（闭包绑定 parentSessionId——
 * 同一主 Agent 派发的 Worker 归属该会话，多侧边栏实例互不混淆）。
 */
export async function createParentWorkerTools(parentSessionId: string, delegate: SubagentToolDelegate) {
  const { defineTool } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
    '@earendil-works/pi-coding-agent'
  )
  // typebox 是 pi 的传递依赖；运行时经 Node 解析，TS 侧无类型声明可用。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Type } = await importEsm<{ Type: any }>('typebox')

  const subagentTool = defineTool({
    name: 'subagent',
    label: '派发 Worker',
    promptSnippet: '把任务委派给独立上下文的 Worker 执行（侦察/审查/实施/咨询）。',
    description:
      '把任务委派给一个拥有独立上下文窗口的子 Agent（Worker）执行。Worker 看不到本会话的对话历史，' +
      '所以 prompt 任务书必须写足背景：目标、相关文件、约束、验收标准都要交代清楚。\n\n' +
      '何时该用：① 侦察/审查类辅助工作——隔离上下文，避免大量工具输出污染本会话；' +
      '② 可并行的独立任务（后台模式）；③ 需要不同行为准则的角色（审查员只读、顾问只挑战不动手）。\n' +
      '何时不该用：简单一步到位的事情自己做更快；需要对话上下文才能完成的任务。\n\n' +
      `可用类型：\n${workerTypeListText()}\n\n` +
      '前台（默认）：阻塞等待完成，结果直接作为工具返回。后台（run_in_background=true）：立即返回 worker id，' +
      '完成后你会收到通知——收到通知后必须用 worker_result 拉取完整结果并整合进你的工作，不得派发后遗忘。' +
      '续跑：填 resume=worker_id 时进入续跑模式，携带新 prompt 继续该 Worker 的既有会话（上下文完整保留），' +
      '用于回答它的提问或追加任务。',
    parameters: Type.Object({
      worker_type: Type.Optional(Type.String({ description: 'scout / worker / reviewer / oracle / general，缺省 general' })),
      prompt: Type.String({ description: '任务书：作为 Worker 的第一条用户消息，必须写足背景' }),
      description: Type.Optional(Type.String({ description: '一句话标题（UI 展示用），缺省取 prompt 前 48 字符' })),
      model: Type.Optional(Type.String({ description: '模型覆盖（完整模型 ID），缺省继承本会话模型' })),
      max_turns: Type.Optional(Type.Number({ description: 'turn 硬上限，0 为不限；缺省按类型' })),
      run_in_background: Type.Optional(Type.Boolean({ description: 'true 后台运行（立即返回），缺省 false（前台等待）' })),
      resume: Type.Optional(Type.String({ description: '填 worker_id 进入续跑模式：携带新 prompt 继续既有会话' }))
    }),
    execute: async (
      _toolCallId: string,
      params: {
        worker_type?: string
        prompt: string
        description?: string
        model?: string
        max_turns?: number
        run_in_background?: boolean
        resume?: string
      },
      _signal: AbortSignal,
      _onUpdate: unknown,
      _ctx: unknown
    ) => {
      if (!params.prompt?.trim()) return textResult('错误：prompt 任务书不能为空')
      if (params.resume) {
        const result = await delegate.resume({
          workerId: params.resume,
          prompt: params.prompt,
          inBackground: params.run_in_background === true
        })
        return textResult(result.text)
      }
      const spawnParams = {
        parentSessionId,
        workerType: params.worker_type ?? 'general',
        prompt: params.prompt,
        description: params.description,
        modelId: params.model,
        maxTurns: params.max_turns
      }
      const result =
        params.run_in_background === true
          ? delegate.spawnBackground(spawnParams)
          : await delegate.spawnForeground(spawnParams)
      return textResult(result.text)
    }
  })

  const workerResultTool = defineTool({
    name: 'worker_result',
    label: '读取 Worker 结果',
    promptSnippet: '查询后台 Worker 的状态或拉取完整结果。',
    description:
      '查询一个 Worker 的当前状态与结果。后台 Worker 完成通知只含结果预览，完整结果用本工具拉取。' +
      '仍在运行的 Worker 返回状态说明。结果超过 20KB 会截断。',
    parameters: Type.Object({
      worker_id: Type.String({ description: '派发时返回的 worker id（wk- 开头）' })
    }),
    execute: (_toolCallId: string, params: { worker_id: string }, _signal: AbortSignal, _onUpdate: unknown, _ctx: unknown) => {
      const result = delegate.getResult(params.worker_id)
      return Promise.resolve(textResult(result.text))
    }
  })

  const workerSteerTool = defineTool({
    name: 'worker_steer',
    label: '转向 Worker',
    promptSnippet: '向运行中的 Worker 注入转向消息。',
    description:
      '向一个仍在运行的 Worker 发送转向消息。消息会在其当前工具执行完的回合边界注入对话（user 消息），' +
      '用于中途纠正方向、补充信息或缩小范围。只对运行中的 Worker 有效。',
    parameters: Type.Object({
      worker_id: Type.String({ description: 'worker id' }),
      message: Type.String({ description: '转向消息内容' })
    }),
    execute: async (_toolCallId: string, params: { worker_id: string; message: string }, _signal: AbortSignal, _onUpdate: unknown, _ctx: unknown) => {
      if (!params.message?.trim()) return textResult('错误：转向消息不能为空')
      const result = await delegate.steer(params.worker_id, params.message)
      return textResult(result.text)
    }
  })

  // customTools 期望宽化的 ToolDefinition；运行时行为不受影响。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return [subagentTool, workerResultTool, workerSteerTool] as any[]
}

/**
 * 创建 Worker 会话侧的两个工具（闭包绑定该 Worker 的回调）。
 * recordQuestion：写入当前 run 的 pendingQuestion；announceUpdate：通报进通知闸门。
 */
export async function createChildWorkerTools(callbacks: {
  recordQuestion: (question: string) => void
  announceUpdate: (message: string) => void
}) {
  const { defineTool } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
    '@earendil-works/pi-coding-agent'
  )
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Type } = await importEsm<{ Type: any }>('typebox')

  const notifyParentTool = defineTool({
    name: 'notify_parent',
    label: '通报主 Agent',
    promptSnippet: '向主 Agent 发一条单向通报，然后继续工作。',
    description:
      '向派发你的主 Agent 发送一条单向通报并继续工作。只用于改变主 Agent 决策的实质性发现——' +
      '前提错误、范围膨胀、方向需要调整——不用于例行进度汇报。它不会等待回复；主 Agent 如果想调整你的方向会主动 steer 你。',
    parameters: Type.Object({
      message: Type.String({ description: '主 Agent 需要立即知道（而非结束时才知道）的发现' })
    }),
    execute: (_toolCallId: string, params: { message: string }, _signal: AbortSignal, _onUpdate: unknown, _ctx: unknown) => {
      const truncated = params.message.length > 2000
      callbacks.announceUpdate(truncated ? params.message.slice(0, 2000) : params.message)
      const note = truncated ? ' 你的消息被截断到 2000 字符，下次写短一些。' : ''
      return Promise.resolve(
        textResult(`通报已发送给主 Agent。继续你的工作；如果它需要调整方向会主动 steer 你。${note}`)
      )
    }
  })

  const askParentTool = defineTool({
    name: 'ask_parent',
    label: '提问主 Agent',
    promptSnippet: '向主 Agent 提问，然后立即结束回合等待答复。',
    description:
      '向派发你的主 Agent 记录一个问题。当你缺少只有主 Agent（或用户）才知道、且答案会改变你行动方向的信息时使用；' +
      '否则请说明你的假设并继续。调用之后立即结束你的回合——主 Agent 会通过续跑（resume）答复你，你将带着完整上下文继续。',
    parameters: Type.Object({
      question: Type.String({ description: '必须由主 Agent 回答后才能继续的问题' })
    }),
    execute: (_toolCallId: string, params: { question: string }, _signal: AbortSignal, _onUpdate: unknown, _ctx: unknown) => {
      callbacks.recordQuestion(params.question)
      return Promise.resolve(
        textResult('问题已记录给主 Agent。立即结束你的回合——它会通过续跑答复你，你将带着完整上下文继续。')
      )
    }
  })

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return [notifyParentTool, askParentTool] as any[]
}
