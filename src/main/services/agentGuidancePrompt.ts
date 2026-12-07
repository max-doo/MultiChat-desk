/**
 * Static tool-usage guidance appended to every agent system prompt. Kept
 * separate from shellEnvironmentPrompt (which carries fresh per-turn facts):
 * these are stable behavioral rules that must not drift with the environment.
 *
 * Reading guidance exists because truncated reads used to cascade into
 * measure-then-slice PowerShell loops; `read` output is exempt from the
 * compression hard cap, so the cheapest correct path is always the read tool
 * itself. Keep this short — one line per rule, no restating tool schemas.
 */
export function fileReadingGuidancePrompt(): string {
  return (
    '<file-reading-strategy>\n' +
    'Prefer the read tool for file contents; its output is never truncated when produced, so a file under ' +
    'its own size limit arrives complete in one call. If read reports truncation, continue with the exact ' +
    'offset it prints until the file is finished — never guess offsets, never probe file length first, and ' +
    'never reassemble content with shell array slicing.\n' +
    'When you only need specific parts of a large file, locate them first with the command tool (rg on any ' +
    'platform when available, otherwise grep or findstr), then read just those ranges with offset/limit. Read a file end-to-end ' +
    'only when the task actually requires its full content.\n' +
    'The context-compression archive directory holds complete copies of oversized outputs for recovery. ' +
    'For file content always prefer re-reading the source file; use archive copies only to recover command ' +
    'output that cannot simply be re-run, and read them with offset/limit like any other file.\n' +
    '</file-reading-strategy>'
  )
}

/**
 * 子 Agent（Worker）委派引导：追加到父会话系统提示词（newSession/resumeSession/
 * forkSession 装配路径）。措辞精炼、每句指向行为——这是派发行为质量的关键约束，
 * 依据 docs/agent/agent-subagent-dev-plan.md 7.5。Worker 子会话自身的角色引导
 * 在 subagentTypes.ts 的角色片段中，不在此。
 */
export function workerDelegationGuidancePrompt(): string {
  return (
    '<worker-delegation>\n' +
    '你可以用 subagent 工具派发子 Agent（Worker）在隔离的上下文中执行任务。' +
    '适合委派的工作：大范围代码侦察、独立审查、可并行的子任务、工具输出量大而你自己不需要过程细节的工作。\n' +
    'Worker 看不到本次对话——prompt 任务书必须写足背景：目标、相关文件路径、约束、验收标准，让它能独立开工。\n' +
    '需要它的结果才能继续时前台派发；互不依赖的多项工作用 run_in_background 并行派发。' +
    '后台 Worker 完成时你会收到 <worker-notification>：届时必须用 worker_result 收集完整结果并整合进你的回答，不得派发后遗忘。\n' +
    '复杂或大范围任务可按需调大 max_turns；若 Worker 触达 turn 上限中止，其上下文仍保留，优先用 resume 续跑或要求继续补齐，不必自己从头重做。\n' +
    'subagent 的 model 参数可指定 Worker 模型，缺省继承你当前的模型；指定前先用 list_models 查询准确的 "provider/model-id"，自己猜的 ID 无效时会静默回退为继承。\n' +
    '</worker-delegation>'
  )
}
