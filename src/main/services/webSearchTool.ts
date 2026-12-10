import { agentTaskService } from './AgentTaskService'
import { formatSerpAnswer, serpSearch } from './serpFallback'
import type { AgentToolResult } from '@earendil-works/pi-coding-agent'
import {
  AGENT_TASK_DEFAULT_TIMEOUT_MS,
  AGENT_TASK_MAX_TIMEOUT_MS,
  AGENT_TASK_RESEARCH_TIMEOUT_MS,
  isAgentTaskTerminal,
  type AgentTaskView
} from '../../shared/types/agentTask'

interface WebSearchParams {
  query: string
  platform?: string
  research?: boolean
  timeout_sec?: number
}

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

export async function createWebSearchTool() {
  const { defineTool } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
    '@earendil-works/pi-coding-agent'
  )
  // typebox 是 pi 的传递依赖；运行时经 Node 解析，TS 侧无类型声明可用——
  // 各 *Tool.ts 中重复的该注释以此处为准，不再赘述。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Type } = await importEsm<{ Type: any }>('typebox')

  const PLATFORM_IDS = [
    'auto',
    'chatgpt',
    'gemini',
    'claude',
    'deepseek',
    'grok',
    'qwen',
    'kimi',
    'doubao',
    'perplexity',
    'chatglm',
    'yiyan',
    'yuanbao',
    'arena'
  ] as const

  const SEARCH_PROMPT = (q: string) =>
    `请使用联网搜索功能，搜索以下关键词并提供最新、准确的信息。\n\n` +
    `搜索关键词：${q}\n\n` +
    `要求：\n` +
    `1. 给出结论摘要，直接回答问题。\n` +
    `2. 每个关键事实必须附上原始来源链接（完整 URL），不要使用二手转载。\n` +
    `3. 标注关键信息的发布时间或时效性。\n` +
    `4. 如果不同来源说法冲突，列出分歧点。\n` +
    `5. 用 Markdown 格式回复。`

  const POLL_INTERVAL_MS = 500

  // 认证类终态可换下一个候选平台重试：这些失败只说明该平台登录态不可用，
  // 其他平台不受影响。PAGE_NOT_READY 的文案也明确指向登录态问题，一并纳入。
  function isAuthFailure(code?: string, message?: string): boolean {
    return (
      code === 'AUTH_REQUIRED' ||
      code === 'AUTH_LOST' ||
      (code === 'PAGE_NOT_READY' && !!message && message.includes('登录'))
    )
  }

  // auto 模式产出按序排列的候选平台列表，无候选时返回空数组（由调用方决定兜底或报错）：
  // 先已登录（含缓存判定，cookie 可能过期，失效时级联到下一个）、
  // 再登录态未知——kimi/deepseek 等凭证在 localStorage 的平台没打开页面时能力表读不到准确状态，
  // 它们当中可能就有已登录平台，页面侧仲裁比猜更准，确认游客的平台才排除。
  async function resolveCandidates(requested: string, research: boolean): Promise<string[]> {
    if (requested !== 'auto') return [requested]
    const caps = await agentTaskService.capabilities()
    const ranked = caps.sort(
      (a, b) => (a.busySignal === 'adapted' ? 0 : 1) - (b.busySignal === 'adapted' ? 0 : 1)
    )
    const signedIn = ranked.filter((c) => c.signedIn === true && (!research || c.deepResearch))
    const unknown = ranked.filter((c) => c.signedIn !== true && c.signedIn !== false && (!research || c.deepResearch))
    return [...signedIn, ...unknown].map((c) => c.id)
  }

  // SERP 直连兜底：仅 auto + 普通问答模式启用（指定平台按用户意图报错；
  // research 深度研究 SERP 无法替代，保持报错）。reason 说明触发原因，写进答案便于用户理解。
  async function serpFallbackResult(query: string, reason: string): Promise<AgentToolResult<Record<string, unknown>>> {
    const serp = await serpSearch(query).catch(() => null)
    if (!serp) {
      const msg = `${reason}，且直连搜索引擎兜底（duckduckgo/bing）也不可用（网络受限或搜索引擎反爬），请检查网络或登录 AI 平台后重试`
      return {
        content: [{ type: 'text', text: `web_search 不可用: ${msg}` }],
        details: { error: msg },
        isError: true
      }
    }
    const answer = formatSerpAnswer(query, serp.engine, serp.results)
    const platform = `serp:${serp.engine}`
    return {
      content: [{ type: 'text', text: answer }],
      details: { platform, fallback: true, sources: serp.results.map((r) => r.url) },
      structuredContent: {
        answer,
        sources: serp.results.map((r) => r.url),
        platform
      }
    }
  }

  function extractSources(markdown: string): string[] {
    const urls = new Set<string>()
    for (const m of markdown.matchAll(/\((https?:\/\/[^)\s]+)\)/g)) urls.add(m[1])
    for (const m of markdown.matchAll(/(?<![\w/])(https?:\/\/[^\s"'<>\]]+)/g)) urls.add(m[1])
    return [...urls].filter((u) => !/\.(png|jpe?g|gif|webp|svg|ico)($|\?)/i.test(u)).slice(0, 30)
  }

  async function waitTerminal(taskId: string, signal: AbortSignal | undefined, onProgress?: (view: AgentTaskView) => void): Promise<AgentTaskView> {
    for (;;) {
      if (signal?.aborted) {
        await agentTaskService.cancel(taskId).catch(() => null)
        throw new Error('web_search 已被取消')
      }
      const view = await agentTaskService.getView(taskId)
      if (!view) throw new Error(`任务不存在: ${taskId}`)
      onProgress?.(view)
      if (isAgentTaskTerminal(view.phase)) return view
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, POLL_INTERVAL_MS)
        const onAbort = (): void => { clearTimeout(timer); reject(new Error('web_search 已被取消')) }
        signal?.addEventListener('abort', onAbort, { once: true })
        if (signal) setTimeout(() => signal.removeEventListener('abort', onAbort), POLL_INTERVAL_MS + 50)
      })
    }
  }

  return defineTool({
    name: 'web_search',
    label: 'Web Search',
    description:
      '通过 MultiDeck 已登录的 AI 平台联网搜索，返回带来源的答案；research=true 走深度研究（分钟级长报告）。' +
      '默认 platform=auto 按登录平台顺序尝试，全部失效时降级为直连搜索引擎结果（未经 AI 综合）。',
    promptSnippet: 'search the live web via logged-in AI platforms, returns answers with source links',
    promptGuidelines: [
      'Use web_search when the user asks for current/recent information, facts that may have changed, or explicit web lookup.',
      'When platform is serp:duckduckgo or serp:bing, the result is raw search-engine output without AI synthesis: judge freshness/credibility yourself, use web_fetch on the original links for details, and mention to the user that signing in to an AI platform in MultiDeck would give synthesized answers.',
      'The full reply is archived to the replyFile path; if the visible answer is truncated or later compressed away, re-read that file with shell/read tools.'
    ],
    parameters: Type.Object({
      query: Type.String({ description: '要搜索的关键词或问题' }),
      platform: Type.Optional(
        // Type.Unsafe({type:'string',enum}) 替代 Union(Literal…)：序列化从十余个
        // anyOf{type,const} 分支折叠为单个 enum 数组（约 -120 tokens/请求）；校验
        // 语义经 pi-schema constUnion→enumCheck 编译路径实测完全等价，且 Gemini 的
        // parametersJsonSchema 忽略 const、只认 enum，折叠后约束反而更强。
        Type.Unsafe({ type: 'string', enum: [...PLATFORM_IDS], description: '目标平台；auto 自动挑选已登录平台' })
      ),
      research: Type.Optional(
        Type.Boolean({ description: 'true=深度研究模式（分钟级长报告）；false/缺省=普通联网问答（快）' })
      ),
      timeout_sec: Type.Optional(
        Type.Number({ description: '任务硬超时秒数，默认普通 600s / research 1800s', minimum: 30, maximum: AGENT_TASK_MAX_TIMEOUT_MS / 1000 })
      )
    }),
    outputSchema: Type.Object({
      answer: Type.String(),
      sources: Type.Array(Type.String()),
      platform: Type.String(),
      taskId: Type.Optional(Type.String()),
      replyFile: Type.Optional(Type.String()),
      conversationUrl: Type.Optional(Type.String())
    }),
    async execute(_toolCallId: string, params: WebSearchParams, signal: AbortSignal | undefined, onUpdate?: (update: AgentToolResult<Record<string, unknown>>) => void): Promise<AgentToolResult<Record<string, unknown>>> {
      const research = params.research === true
      const isAuto = (params.platform ?? 'auto') === 'auto'
      const candidates = await resolveCandidates(params.platform ?? 'auto', research)
      const timeoutMs = params.timeout_sec
        ? Math.round(params.timeout_sec * 1000)
        : research
          ? AGENT_TASK_RESEARCH_TIMEOUT_MS
          : AGENT_TASK_DEFAULT_TIMEOUT_MS

      // 事前触发点：一个候选都没有（所有平台确认游客态且连未知态都没有）。
      // 仅 auto + 普通问答走 SERP 兜底；research/指定平台保持明确报错。
      if (!candidates.length) {
        if (research) {
          const msg = 'research=true 需要已登录的深度研究适配平台（如 chatgpt/gemini/claude），请在 MultiDeck 中登录后重试'
          return {
            content: [{ type: 'text', text: `web_search 不可用: ${msg}` }],
            details: { error: msg, code: 'AUTH_REQUIRED' },
            isError: true
          }
        }
        if (isAuto) {
          return serpFallbackResult(params.query, '没有已登录的可用 AI 平台')
        }
      }

      // 候选级联：认证类失败换下一个平台重试（登录态缓存过期、游客态等只影响单个平台）；
      // 非认证失败（超时/取消/页面异常）直接返回，换平台无意义。
      const authErrors: string[] = []
      for (const platform of candidates) {
        const submit = await agentTaskService.submit({
          platform,
          query: SEARCH_PROMPT(params.query),
          mode: research ? 'deep_research' : 'chat',
          timeoutMs
        })
        if (!submit.success || !submit.data) {
          const msg = submit.error ?? 'submit failed'
          if (isAuthFailure(submit.code, msg)) {
            authErrors.push(`${platform}: ${msg}`)
            continue
          }
          return {
            content: [{ type: 'text', text: `web_search 提交失败: ${msg}` }],
            details: { error: msg, code: submit.code },
            isError: true
          }
        }

        const view = await waitTerminal(submit.data.taskId, signal, (state) => {
          onUpdate?.({
            content: [{ type: 'text', text: `web_search 正在执行：${state.phase}` }],
            details: { taskId: state.taskId, phase: state.phase }
          })
        })
        if (view.phase !== 'done') {
          const msg = view.error ? `${view.error.code}: ${view.error.message}` : `任务终态=${view.phase}`
          if (isAuthFailure(view.error?.code, view.error?.message)) {
            authErrors.push(`${platform}: ${msg}`)
            continue
          }
          return {
            content: [{ type: 'text', text: `web_search 未完成: ${msg}` }],
            details: { error: msg, taskId: view.taskId, phase: view.phase },
            isError: true
          }
        }

        const result = await agentTaskService.getResult(view.taskId)
        const answer = result?.reply ?? ''
        const sources = extractSources(answer)
        let replyFile = result?.replyFile
        if (!replyFile) {
          for (let i = 0; i < 5 && !replyFile; i++) {
            await new Promise((r) => setTimeout(r, 200))
            replyFile = (await agentTaskService.getResult(view.taskId))?.replyFile
          }
        }
        const archiveNote = replyFile ? `\n\n[完整回复已存档: ${replyFile}]` : ''
        return {
          content: [{ type: 'text', text: answer + archiveNote }],
          details: { platform: view.platform, taskId: view.taskId, sources, ...(replyFile ? { replyFile } : {}) },
          structuredContent: {
            answer,
            sources,
            platform: view.platform,
            taskId: view.taskId,
            ...(replyFile ? { replyFile } : {}),
            ...(result?.conversationUrl ?? view.conversationUrl ? { conversationUrl: result?.conversationUrl ?? view.conversationUrl } : {})
          }
        }
      }

      // 事后触发点：候选平台全部死于认证类失败，说明没有任何平台登录态实际可用。
      // 同样仅 auto + 普通问答走 SERP 兜底。
      const reason = !isAuto
        ? authErrors[0] ?? '平台登录态不可用'
        : `所有候选平台均因登录态问题不可用` +
          (authErrors.length ? `\n` + authErrors.map((e) => `- ${e}`).join('\n') : '')
      if (!research && isAuto) {
        return serpFallbackResult(params.query, reason)
      }
      const msg = isAuto
        ? `${reason}，请在 MultiDeck 中登录至少一个 AI 平台后重试`
        : reason
      return {
        content: [{ type: 'text', text: `web_search 不可用: ${msg}` }],
        details: { error: msg, code: 'AUTH_REQUIRED' },
        isError: true
      }
    }
  })
}
