/**
 * 会话自动命名的纯逻辑模块：提示词构建与模型输出清洗/校验。
 *
 * 与 AgentSessionService 解耦（无 Electron/pi 依赖），便于直接用 tsx 做
 * 纯函数验证。失败判定规则（命中任意一条即视为命名失败，保留截断兜底）：
 *   1. 未配置命名模型，或配置的模型在目录中不存在/供应商已停用；
 *   2. LLM 调用异常（网络/鉴权/限流/超时 30s）或流以 error/aborted 终止；
 *   3. stopReason 为 length（输出被截断，标题不完整）；
 *   4. 响应为空、无法提取出 title 字段，或清洗后为空串/超长/含思考泄漏；
 *   5. 竞态守卫：生成期间用户已手动重命名（session_info 已存在）。
 *
 * 提示词按业界主流实践（ChatGPT/Claude/LibreChat/Open WebUI 系）设计：
 * 仅依据首条用户消息、对话主语言、尽量短、无标点结尾、JSON 输出契约 + few-shot。
 */

/** 送入命名模型的用户消息字符上限：长贴入（日志/代码/文档）只需语义头部。 */
export const TITLE_INPUT_CHAR_LIMIT = 3000
/** 标题字符硬上限：与历史列表的 48 字截断保持一致。 */
export const TITLE_MAX_CHARS = 48

export const TITLE_SYSTEM_PROMPT =
  'You generate short titles for conversations with an AI coding assistant. ' +
  'You will be given the first message the user sent to the assistant. ' +
  'Rules: use the same language as the user message; be as short as possible ' +
  '(at most 30 characters); never use full-width or half-width punctuation at the end; ' +
  'no quotes, no emoji, no markdown, no newline; capture the user\'s actual goal, not generic words like "help" or "question". ' +
  'If the message is pasted content (code, logs, documents) without an explicit request, infer what the user likely wants to do with it. ' +
  'Respond with JSON only: {"title":"..."}'

const TITLE_FEW_SHOT = [
  { input: '帮我修复这个 useEffect 无限循环的问题', title: '修复 useEffect 无限循环' },
  { input: 'how do I set up a vite plugin for markdown', title: 'Vite markdown plugin setup' },
  { input: '把这份季度报表的数据整理成对比表格，顺便标出异常项', title: '季度报表对比与异常标注' },
  { input: '解释 TCP 三次握手的过程', title: 'TCP 三次握手原理' }
]

/** 组装发给命名模型的 user prompt（few-shot + 真实输入）。 */
export function buildTitlePrompt(userMessage: string): string {
  const trimmed = userMessage.slice(0, TITLE_INPUT_CHAR_LIMIT).trim()
  const examples = TITLE_FEW_SHOT.map(
    (item) => `<message>${item.input}</message>\n{"title":"${item.title}"}`
  ).join('\n\n')
  return `${examples}\n\n<message>${trimmed}</message>`
}

/**
 * 从模型原始输出提取标题。优先严格 JSON 契约；解析失败时退化到
 * "含 title 字段的子串"与首行文本两级宽松提取。全部失败返回 null。
 */
export function extractTitleFromOutput(rawOutput: string): string | null {
  const raw = rawOutput.trim()
  if (!raw) return null

  const candidates: string[] = []

  // 1) 严格 JSON（允许 ```json 围栏包裹）
  const unfenced = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/m, '').trim()
  try {
    const parsed: unknown = JSON.parse(unfenced)
    if (parsed && typeof parsed === 'object' && typeof (parsed as { title?: unknown }).title === 'string') {
      candidates.push((parsed as { title: string }).title)
    }
  } catch {
    // fall through to lenient extraction
  }

  // 2) 子串提取 "title"\s*:\s*"..."（容忍 JSON 前后多余文本或转义破损）
  const fieldMatch = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw)
  if (fieldMatch) {
    try {
      candidates.push(JSON.parse(`"${fieldMatch[1]}"`) as string)
    } catch {
      candidates.push(fieldMatch[1])
    }
  }

  // 3) 首行裸文本：小模型有时会无视 JSON 契约直接输出标题。
  // 仅当输出完全不含 JSON 结构时才启用——否则 preamble+JSON 的整行会
  // 抢在子串提取之前被当成标题。
  const firstLine = raw.split(/\r?\n/, 1)[0]
  if (
    firstLine &&
    !firstLine.startsWith('```') &&
    !raw.includes('{') &&
    !raw.includes('}')
  ) {
    candidates.push(firstLine)
  }

  for (const candidate of candidates) {
    const cleaned = sanitizeTitle(candidate)
    if (cleaned) return cleaned
  }
  return null
}

const TRAILING_PUNCTUATION = /[。．.!！?？;；,，、:：~～…·\-—_]+$/u
// 思考/旁白泄漏判定：英语开口词按词边界；中文"好的/好吧"必须紧跟标点或空白，
// 否则"好的标题范例"这类正当标题会被误杀。
const REASONING_LEAK_PATTERN =
  /^(okay\b|ok\b|let me\b|let's\b|i need\b|i will\b|i'll\b|the user\b|we need\b|looking at\b|好的[，,。.\s]|好吧[，,。.\s]|让我|我需要|我来|用户(想要|需要|在)|首先)/i

/** 清洗单个标题候选；不合格返回 null。 */
export function sanitizeTitle(candidate: string): string | null {
  let text = candidate
  // 去掉成对的包裹引号
  text = text.replace(/^[\s"'「『]+/, '').replace(/[\s"'」』]+$/, '')
  // 压缩空白与换行
  text = text.replace(/\s+/g, ' ').trim()
  // 去掉结尾标点（内部标点保留）
  text = text.replace(TRAILING_PUNCTUATION, '').trim()
  // 剥离常见的 "title:" 前缀泄漏
  text = text.replace(/^title\s*[:：]\s*/i, '').trim()

  if (!text) return null
  if (text.length > TITLE_MAX_CHARS) {
    // 超长输出视为不合格而非再截断：模型没遵守约束时，截断结果往往语义腰斩，
    // 不如保留现有的首消息截断兜底标题。
    return null
  }
  if (REASONING_LEAK_PATTERN.test(text)) return null
  // 整条都是标点/符号的拒绝
  if (!/[\p{L}\p{N}]/u.test(text)) return null
  return text
}
